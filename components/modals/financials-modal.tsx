'use client';
import { useEffect, useState, useRef, useCallback } from 'react';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import DeleteModal from './submodals/delete-submodal';
import LinksRelationshipsModal from './submodals/links-relationships-submodal';
import DatesSubmodal from './submodals/dates-submodal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import NumericInput from '@/components/ui/numeric-input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { ItemNameField } from '@/components/ui/item-name-field';
import {
  ModalToggleTooltip,
  MODAL_TOGGLE_TOOLTIP_COPY,
} from '@/components/ui/modal-toggle-tooltip';
import {
  Plus,
  Trash2,
  Calendar,
  Network,
  CalendarIcon,
  Pencil,
} from 'lucide-react';
import { CustomerCounterpartyRole, FinancialRecord, FinancialRecordCommandInputV1, Item, Site } from '@/types/entities';
import {
  UNIVERSAL_STRUCTURE,
  FinancialStatus
} from '@/types/enums';
import { getCompanyAreas, getPersonalAreas, isCompanyStation, isPersonalStation, getAreaForStation } from '@/lib/utils/business-structure-utils';
import { getStationDisplayLabel } from '@/lib/constants/business-structure-labels';
import type { Station, SubItemType } from '@/types/type-aliases';
import { ItemType, Collection, CharacterRole, EntityType, LinkType } from '@/types/enums';
import { getSubTypesForItemType } from '@/lib/utils/item-utils';
import { getCategoryForItemType, createItemTypeOptionsWithCategories, createStationCategoryOptions, createCharacterOptions, createItemTypeSubTypeOptions, getItemTypeFromCombined, getCategoryFromCombined, getStationFromCombined } from '@/lib/utils/searchable-select-utils';
import { createSiteOptionsWithCategories } from '@/lib/utils/site-options-utils';
import { ClientAPI } from '@/lib/client-api';
import { dispatchEntityUpdated, entityTypeToKind } from '@/lib/ui/ui-events';
import { useUserPreferences } from '@/lib/hooks/use-user-preferences';
import { getCollectionLabel } from '@/lib/constants/collection-labels';
// Side effects handled by parent component via API calls
import { v4 as uuid } from 'uuid';
import { PRICE_STEP, QUANTITY_STEP, J$_TO_USD_RATE } from '@/lib/constants/app-constants';
import { buildFinancialPeriodName } from '@/lib/utils/financial-name-utils';
import { ItemStatus } from '@/types/enums';
import { getItemStatusLabel } from '@/lib/constants/status-display-labels';
import { getZIndexClass } from '@/lib/utils/z-index-utils';
import { VALIDATION_CONSTANTS } from '@/lib/constants/financial-constants';
import ConfirmationModal from './submodals/confirmation-submodal';
import { MonthYearSelector } from '@/components/ui/month-year-selector';
import { ensureCounterpartyRole } from '@/lib/utils/character-role-sync';
import { getFinancialCounterpartyId, getFinancialCounterpartyRole } from '@/lib/financial-record-counterparty-id';
import { extractMoneyValue, toMoney } from '@/lib/utils/financial-utils';
import { getLinkedCharacterId, getLinkedSiteId } from '@/lib/utils/entity-link-selectors';


// FinancialsModal: UI-only form for financial record data collection and validation
// Side effects and persistence handled by parent component

const toCustomerCounterpartyRole = (role?: CharacterRole): CustomerCounterpartyRole =>
  role === CharacterRole.BENEFICIARY ? CharacterRole.BENEFICIARY : CharacterRole.CUSTOMER;

interface FinancialsModalProps {
  record?: FinancialRecord | null;
  year: number;
  month: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (record: FinancialRecordCommandInputV1, force?: boolean) => Promise<void>;
  onDelete?: () => void;
}



export default function FinancialsModal({ record, year, month, open, onOpenChange, onSave, onDelete }: FinancialsModalProps) {
  const { getPreference, setPreference } = useUserPreferences();

  // User preference functions - memoized to prevent dependency changes
  const getLastUsedStation = useCallback((): Station => {
    const saved = getPreference('finrec-modal-last-station');
    return (saved as Station) || ('strategy' as Station);
  }, [getPreference]);

  const getLastUsedCategory = useCallback((station: Station): Station => {
    const saved = getPreference(`finrec-modal-last-category-${station}`);
    if (saved) return saved as Station;
    const area = getAreaForStation(station);
    if (!area) return 'strategy' as Station;
    const categories = UNIVERSAL_STRUCTURE[area];
    return (categories && categories.length > 0 ? categories[0] : station) as Station;
  }, [getPreference]);


  // Helper function to get the correct value format for SearchableSelect
  const getStationValue = (station: Station): string => {
    const area = getAreaForStation(station);
    return `${area}:${station}`;
  };

  const [formData, setFormData] = useState({
    name: '',
    description: '',
    station: getLastUsedStation(),
    cost: 0,
    costString: '0',
    revenue: 0,
    revenueString: '0',
    jungleCoins: 0,
    jungleCoinsString: '0',
    status: FinancialStatus.DONE as FinancialStatus,  // Status field with default
    site: '',
    targetSite: '',
    characterId: null as string | null,
    customerCharacterRole: toCustomerCounterpartyRole(CharacterRole.CUSTOMER),
    isNewCustomer: true,
    newCustomerName: '',
    outputItemType: '' as ItemType | '',
    outputQuantity: 1,
    outputQuantityString: '1',
    outputUnitCost: 0,
    outputUnitCostString: '0',
    outputItemName: '',
    outputItemCollection: undefined as Collection | undefined,
    outputItemSubType: undefined as SubItemType | undefined,
    outputItemPrice: 0,
    outputItemPriceString: '0',
    isNewItem: false,
    isSold: false,
    outputItemId: null as string | null,
    year: year,
    month: month
  });

  const [items, setItems] = useState<Item[]>([]);
  const [existingItems, setExistingItems] = useState<Item[]>([]);
  const [characters, setCharacters] = useState<any[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [outputItemTypeSubType, setOutputItemTypeSubType] = useState<string>('none:');
  const [outputItemStatus, setOutputItemStatus] = useState<ItemStatus>(ItemStatus.FOR_SALE);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showRelationshipsModal, setShowRelationshipsModal] = useState(false);

  // Dates Submodal State
  const [showDatesModal, setShowDatesModal] = useState(false);
  const [localDoneAt, setLocalDoneAt] = useState<Date | undefined>(
    record?.lifecycle?.doneAt ? new Date(record.lifecycle.doneAt) : undefined
  );

  // Guard for one-time initialization of new records
  const didInitRef = useRef(false);
  // Identity Vault: Persist ID across renders
  const draftId = useRef(record?.id || uuid());

  // Duplicate Shield State
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [duplicateErrorMessage, setDuplicateErrorMessage] = useState('');
  const [pendingDuplicateRecord, setPendingDuplicateRecord] = useState<FinancialRecord | null>(null);
  const [showNameSubModal, setShowNameSubModal] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  // Emissary column expansion state with persistence
  const [emissaryColumnExpanded, setEmissaryColumnExpanded] = useState(false);

  const toggleEmissaryColumn = () => {
    const newValue = !emissaryColumnExpanded;
    setEmissaryColumnExpanded(newValue);
    setPreference('finrec-modal-emissary-expanded', String(newValue));
  };

  // Description expansion state with persistence
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);

  const toggleDescription = () => {
    const newValue = !descriptionExpanded;
    setDescriptionExpanded(newValue);
    setPreference('finrec-modal-description-expanded', String(newValue));
  };

  // Load items on mount
  useEffect(() => {
    const loadUIData = async () => {
      try {
        const [itemsData, charactersData, sitesData] = await Promise.all([
          ClientAPI.getItems(),
          ClientAPI.getCharacters(),
          ClientAPI.getSites()
        ]);
        setItems(itemsData);
        setExistingItems(itemsData); // For item selection
        setCharacters(charactersData);
        setSites(sitesData);
        setDataLoaded(true);
      } catch (error) {
        console.error('Failed to load UI data for record modal:', error);
      }
    };
    loadUIData();
  }, []);

  // Load preferences after hydration to prevent SSR mismatches
  useEffect(() => {
    const savedEmissary = getPreference('finrec-modal-emissary-expanded');
    if (savedEmissary === 'true') {
      setEmissaryColumnExpanded(true);
    }

    const savedDescription = getPreference('finrec-modal-description-expanded');
    if (savedDescription === 'true') {
      setDescriptionExpanded(true);
    }
  }, [getPreference]);

  // Smart detection: Determine if this is Company or Personal based on station
  const isCompany = isCompanyStation(formData.station);
  const isPersonal = isPersonalStation(formData.station);

  useEffect(() => {
    if (!open) {
      didInitRef.current = false;
      return;
    }

    if (record && record.id) {
      const productionPlan = record.context?.productionPlan;
      const jungleCoins = record.context?.jungleCoins ?? 0;
      setFormData({
        name: record.name,
        description: record.description || '',
        station: record.station as Station,
        cost: extractMoneyValue(record.cost),
        costString: extractMoneyValue(record.cost).toString(),
        revenue: extractMoneyValue(record.revenue),
        revenueString: extractMoneyValue(record.revenue).toString(),
        jungleCoins,
        jungleCoinsString: jungleCoins.toString(),
        status:
          String(record.status) === 'Collected'
            ? FinancialStatus.DONE
            : record.status || FinancialStatus.DONE,
        site: '',
        targetSite: '',
        characterId: getFinancialCounterpartyId(record),
        customerCharacterRole: toCustomerCounterpartyRole(getFinancialCounterpartyRole(record) || undefined),
        isNewCustomer: !getFinancialCounterpartyId(record), // Toggle based on whether customer exists
        newCustomerName: '',
        outputItemType: (productionPlan?.outputItemType as ItemType) || '',
        outputQuantity: productionPlan?.outputQuantity ?? 1,
        outputQuantityString: (productionPlan?.outputQuantity ?? 1).toString(),
        outputUnitCost: extractMoneyValue(productionPlan?.outputUnitCost),
        outputUnitCostString: extractMoneyValue(productionPlan?.outputUnitCost).toString(),
        outputItemName: productionPlan?.outputItemName || '',
        outputItemCollection: productionPlan?.outputItemCollection || undefined,
        outputItemSubType: productionPlan?.outputItemSubType,
        outputItemPrice: extractMoneyValue(productionPlan?.outputItemPrice),
        outputItemPriceString: extractMoneyValue(productionPlan?.outputItemPrice).toString(),
        isNewItem: productionPlan?.isNewItem || false,
        isSold: productionPlan?.isSold || false,
        // The selected Item is a FINREC_ITEM Link, not FinancialRecord state.
        outputItemId: null,
        year: record.year || year,
        month: record.month || month
      });

      // Initialize the item selection; FinancialRecords do not select a Player
      setSelectedItemId('');
      setLocalDoneAt(record.lifecycle?.doneAt ? new Date(record.lifecycle.doneAt) : undefined);

      // Output-item ownership is a FINREC_ITEM relationship, not a field on
      // FinancialRecord. Rehydrate the UI selection from the authoritative
      // Link Registry when editing an existing record.
      void ClientAPI.getLinksFor({ type: EntityType.FINANCIAL, id: record.id })
        .then((links) => {
          const sourceSiteId = getLinkedSiteId(links, LinkType.FINREC_SITE, 'source');
          const targetSiteId = getLinkedSiteId(links, LinkType.FINREC_SITE, 'target');
          const characterLink = links.find((link: any) =>
            link.linkType === LinkType.FINREC_CHARACTER &&
            link.target?.type === EntityType.CHARACTER
          );
          const characterId = getLinkedCharacterId(links, LinkType.FINREC_CHARACTER);
          setFormData((previous) => ({
            ...previous,
            site: sourceSiteId || '',
            targetSite: targetSiteId || '',
            characterId: characterId || previous.characterId,
            customerCharacterRole: toCustomerCounterpartyRole(
              String(characterLink?.relationship || '').toLowerCase() === 'beneficiary'
                ? CharacterRole.BENEFICIARY
                : CharacterRole.CUSTOMER
            ),
            isNewCustomer: characterLink ? false : previous.isNewCustomer,
          }));
          const itemLink = links.find((link) =>
            link.linkType === LinkType.FINREC_ITEM &&
            link.source?.type === EntityType.FINANCIAL &&
            link.source?.id === record.id &&
            link.target?.type === EntityType.ITEM
          );
          const linkedItemId = itemLink?.target?.id || '';
          setSelectedItemId(linkedItemId);
          setFormData((previous) => ({ ...previous, outputItemId: linkedItemId || null }));
        })
        .catch(() => {
          // A missing or temporarily unavailable projection must not block
          // editing the FinancialRecord itself.
        });

      // Initialize combined item type/subtype field
      if (productionPlan?.outputItemType && productionPlan.outputItemSubType) {
        setOutputItemTypeSubType(`${productionPlan.outputItemType}:${productionPlan.outputItemSubType}`);
      } else if (productionPlan?.outputItemType) {
        setOutputItemTypeSubType(`${productionPlan.outputItemType}:`);
      } else {
        setOutputItemTypeSubType('none:');
      }

      // Initialize item status
      setOutputItemStatus(productionPlan?.isSold ? ItemStatus.SOLD : ItemStatus.FOR_SALE);

      // Reset init guard when editing
      didInitRef.current = false;
      // Sync Vault with existing record ID
      draftId.current = record.id;
    } else if (!didInitRef.current) {
      // New record - initialize once only (don't reset again while user edits)
      didInitRef.current = true;
      // Generate new ID for new record session
      draftId.current = uuid();
      setFormData({
        name: '',
        description: '',
        station: getLastUsedStation(),
        cost: 0,
        costString: '0',
        revenue: 0,
        revenueString: '0',
        jungleCoins: 0,
        jungleCoinsString: '0',
        status: FinancialStatus.DONE,  // Default status for new records
        site: '',
        targetSite: '',
        characterId: null,
        customerCharacterRole: toCustomerCounterpartyRole(CharacterRole.CUSTOMER),
        isNewCustomer: true,
        newCustomerName: '',
        outputItemType: '',
        outputQuantity: 1,
        outputQuantityString: '1',
        outputUnitCost: 0,
        outputUnitCostString: '0',
        outputItemName: '',
        outputItemCollection: undefined,
        outputItemSubType: undefined,
        outputItemPrice: 0,
        outputItemPriceString: '0',
        isNewItem: false,
        isSold: false,
        outputItemId: null,
        year: year,
        month: month
      });
      setSelectedItemId('');
      setOutputItemTypeSubType('none:');
      setOutputItemStatus(ItemStatus.FOR_SALE);
      setLocalDoneAt(undefined);
    }
  }, [record, getLastUsedStation, open, year, month]);

  // Sync year/month for new records when context changes (fixes stale date if filter changes while modal hidden)
  useEffect(() => {
    if (!record) {
      setFormData(prev => ({
        ...prev,
        year: year,
        month: month
      }));
    }
  }, [year, month, record]);

  const handleStationChange = (newStation: Station) => {

    setFormData(prev => ({
      ...prev,
      station: newStation,
    }));
  };

  const handleDatesUpdate = (newDates: { createdAt?: Date; doneAt?: Date; collectedAt?: Date }) => {
    if ((newDates as any).doneAt !== undefined) {
      setLocalDoneAt((newDates as any).doneAt);
    }
  };

  const handleItemTypeChange = (newItemType: ItemType | '') => {
    setFormData({ ...formData, outputItemType: newItemType });
  };

  const handleOutputItemTypeSubTypeChange = (newItemTypeSubType: string) => {
    if (newItemTypeSubType === 'none:') {
      setOutputItemTypeSubType('none:');
      setFormData({ ...formData, outputItemType: '', outputItemSubType: undefined });
    } else {
      setOutputItemTypeSubType(newItemTypeSubType);
      const [itemType, subType] = newItemTypeSubType.split(':');
      const typedSubType = subType ? (subType as SubItemType) : undefined;
      setFormData({
        ...formData,
        outputItemType: itemType as ItemType,
        outputItemSubType: typedSubType,
      });
    }
  };

  const handleNewItemChange = (checked: boolean) => {
    setFormData(prev => ({ ...prev, isNewItem: checked, outputItemId: checked ? null : prev.outputItemId }));
    if (!checked) {
      setFormData(prev => ({ ...prev, outputItemName: '' }));
    }
    if (checked) {
      setSelectedItemId('');
    }
  };

  // Handle item selection from SearchableSelect
  const handleItemSelect = (itemId: string) => {
    setSelectedItemId(itemId);
    if (itemId) {
      const selectedItem = existingItems.find(item => item.id === itemId);
      if (selectedItem) {
        setFormData(prev => ({
          ...prev,
          isNewItem: false,
          outputItemId: selectedItem.id,
          outputItemName: selectedItem.name,
          outputItemType: selectedItem.type,
          outputItemSubType: (selectedItem as any).subItemType ?? undefined,
          outputUnitCost: (selectedItem as any).unitCost,
          outputItemPrice: (selectedItem as any).price,
          outputItemCollection: selectedItem.context?.collection || undefined,
        }));
      }
    } else {
      setFormData(prev => ({ ...prev, outputItemName: '', outputItemId: null, outputItemSubType: undefined }));
    }
  };

  // Helper function to format number with smart decimal display
  const formatSmartDecimal = (num: number): string => {
    const rounded = Math.round(num * 10) / 10; // Round to 1 decimal place
    return rounded % 1 === 0 ? rounded.toString() : rounded.toFixed(1);
  };

  // Number field handlers for zero deletion/replacement (same as Task modal)
  const handleNumberFieldChange = (value: string, setString: (value: string) => void, setNumber: (value: number) => void, min: number = 0) => {
    setString(value);
    // Only update number if it's a valid number
    const numValue = parseFloat(value);
    if (!isNaN(numValue) && numValue >= min) {
      setNumber(numValue);
    }
  };

  const handleNumberFieldBlur = (value: string, setString: (value: string) => void, setNumber: (value: number) => void, min: number = 0) => {
    const numValue = parseFloat(value);
    if (isNaN(numValue) || numValue < min) {
      // Reset to minimum value if invalid
      setString(min.toString());
      setNumber(min);
    } else {
      // Ensure string matches the valid number
      setString(numValue.toString());
      setNumber(numValue);
    }
  };

  // Auto-calculate unit cost and price from total cost/revenue and quantity
  const handleAutoCalculateUnitCost = () => {
    if (formData.outputQuantity > VALIDATION_CONSTANTS.MIN_QUANTITY) {
      let updates: any = {};

      // Calculate unit cost if cost is available
      if (formData.cost > VALIDATION_CONSTANTS.MIN_COST && formData.outputQuantity > VALIDATION_CONSTANTS.MIN_QUANTITY) {
        const calculatedUnitCost = formData.cost / formData.outputQuantity;
        updates.outputUnitCost = calculatedUnitCost;
        updates.outputUnitCostString = formatSmartDecimal(calculatedUnitCost);
      }

      // Calculate price if revenue is available (check both revenue state and revenueString)
      const currentRevenue = formData.revenue || parseFloat(formData.revenueString) || VALIDATION_CONSTANTS.DEFAULT_NUMERIC_VALUE;
      if (currentRevenue > VALIDATION_CONSTANTS.MIN_REVENUE && formData.outputQuantity > VALIDATION_CONSTANTS.MIN_QUANTITY) {
        const calculatedPrice = currentRevenue / formData.outputQuantity;
        updates.outputItemPrice = calculatedPrice;
        updates.outputItemPriceString = formatSmartDecimal(calculatedPrice);
      }

      if (Object.keys(updates).length > 0) {
        setFormData({
          ...formData,
          ...updates
        });
      }
    }
  };

  const getCustomerCharacterOptions = () => {
    return createCharacterOptions(characters);
  };

  const setCounterpartyRole = (role: CharacterRole) => {
    setFormData((prev) => ({
      ...prev,
      customerCharacterRole: toCustomerCounterpartyRole(role),
    }));
  };

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);

    const recordId = draftId.current;
    const station = formData.station;
    const context = {
      ...(formData.jungleCoins !== 0 ? { jungleCoins: formData.jungleCoins } : {}),
      ...(formData.isNewCustomer && formData.newCustomerName.trim()
        ? { newCustomerName: formData.newCustomerName.trim() }
        : {}),
      ...(formData.outputItemType || formData.outputItemName
        ? {
            productionPlan: {
              ...(formData.outputItemId && !formData.isNewItem
                ? { outputItemId: formData.outputItemId }
                : {}),
              outputItemType: formData.outputItemType || undefined,
              outputQuantity: formData.outputQuantity || undefined,
              outputUnitCost: toMoney(formData.outputUnitCost),
              outputItemName: formData.outputItemName || undefined,
              outputItemCollection: formData.outputItemCollection || undefined,
              outputItemSubType: formData.outputItemSubType || undefined,
              outputItemPrice: toMoney(formData.outputItemPrice),
              isNewItem: formData.isNewItem,
              isSold: outputItemStatus === ItemStatus.SOLD,
              outputItemStatus,
            },
          }
        : {}),
    };

    const recordData: FinancialRecord = {
      id: recordId,
      schemaVersion: 1,
      version: record?.version ?? 0,
      name: formData.name || buildFinancialPeriodName(formData.station, formData.year, formData.month),
      ...(formData.description?.trim() ? { description: formData.description.trim() } : {}),
      createdAt: record?.createdAt || new Date(),
      updatedAt: new Date(),
      year: formData.year,
      month: formData.month,
      station: formData.station as Station,
      type: isCompany ? 'company' : 'personal',
      ...(record?.salesChannel != null ? { salesChannel: record.salesChannel } : {}),
      cost: toMoney(formData.cost),
      revenue: toMoney(formData.revenue),
      netCashflow: toMoney(formData.revenue - formData.cost),
      status:
        String(formData.status) === 'Collected'
          ? FinancialStatus.DONE
          : formData.status,
      lifecycle: {
        ...record?.lifecycle,
        doneAt:
          localDoneAt ??
          (String(formData.status) !== String(FinancialStatus.PENDING) ? new Date() : undefined),
      },
      ...(Object.keys(context).length > 0 ? { context } : {}),
    };
    const financialCommand = {
      ...recordData,
      __financialRelations: {
        siteId: formData.site || null,
        targetSiteId: formData.targetSite || null,
        characterId: formData.isNewCustomer ? null : formData.characterId,
        // Source relationships are rehydrated from canonical Links; this
        // modal only submits the explicit relation command when editing.
        characterRelationship: formData.isNewCustomer ? null : formData.customerCharacterRole,
      },
    } satisfies FinancialRecordCommandInputV1;

    // Save user preferences
    setPreference('finrec-modal-last-station', recordData.station as any);

    try {
      // Emit pure record entity - Links System handles all relationships automatically
      await onSave(financialCommand);
      await ensureCounterpartyRole(formData.isNewCustomer ? null : formData.characterId, formData.customerCharacterRole);

      // Dispatch UI update events AFTER successful save
      dispatchEntityUpdated(entityTypeToKind(EntityType.FINANCIAL));

      onOpenChange(false);
    } catch (error) {
      console.error('Save failed:', error);
      if (error instanceof Error && error.message.includes('DUPLICATE_FINANCIAL_DETECTED')) {
        setPendingDuplicateRecord(recordData);
        setDuplicateErrorMessage(error.message.replace('DUPLICATE_FINANCIAL_DETECTED: ', ''));
        setShowDuplicateModal(true);
      } else {
        // Keep modal open on other errors (could add alert here)
        alert(error instanceof Error ? error.message : 'Failed to save record');
      }
    } finally {
      setIsSaving(false);
    }
  };

  // Get available categories based on selected station
  const finrecStationArea = getAreaForStation(formData.station);
  const availableCategories = finrecStationArea ? [...UNIVERSAL_STRUCTURE[finrecStationArea]] : [];

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent zIndexLayer={'MODALS'} className="w-full max-w-7xl h-[90vh]">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div>
                <DialogTitle>
                  {record ? 'Edit Financial' : `Create New ${isCompany ? 'Company' : 'Personal'} Financial`}
                </DialogTitle>
                <DialogDescription>
                  {record
                    ? 'Modify financial details'
                    : `Create a new ${isCompany ? 'company' : 'personal'} financial for ${formData.year}-${formData.month.toString().padStart(2, '0')}`
                  }
                </DialogDescription>
              </div>
              <div className="text-sm font-medium text-muted-foreground">
                Financial Type: <span className="text-foreground">{isCompany ? 'Company' : 'Personal'}</span> |
                Station:{' '}
                <span className="text-foreground">{getStationDisplayLabel(formData.station)}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <div>
                  <div className="text-xs text-muted-foreground mb-1">Record Date</div>
                  <MonthYearSelector
                    currentYear={formData.year}
                    currentMonth={formData.month}
                    onYearChange={(y) => setFormData(prev => ({ ...prev, year: y }))}
                    onMonthChange={(m) => setFormData(prev => ({ ...prev, month: m }))}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => {
                    setNameDraft(formData.name);
                    setShowNameSubModal(true);
                  }}
                >
                  <Pencil className="h-3 w-3 mr-1" />
                  Name
                </Button>
              </div>
            </div>
          </DialogHeader>

          {/* Content */}
          <div className="px-6 overflow-y-auto" style={{ maxHeight: 'calc(90vh - 220px)' }}>
            <div className={`grid gap-4 ${emissaryColumnExpanded ? 'grid-cols-4' : 'grid-cols-3'}`}>
              {/* Column 1: NATIVE (Basic Info) */}
              <div className="space-y-3">

                <div className="space-y-2">
                  <Label htmlFor="name" className="text-xs">Name *</Label>
                  <Input
                    id="name"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="Financial record name..."
                    className="h-8 text-sm"
                    autoFocus
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="description" className="text-xs">Description</Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={toggleDescription}
                      className="h-6 px-2 text-xs"
                    >
                      {descriptionExpanded ? '▼' : '▶'}
                    </Button>
                  </div>
                  {descriptionExpanded && (
                    <Textarea
                      id="description"
                      value={formData.description}
                      onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                      placeholder="Financial description..."
                      className="h-16 text-sm resize-none"
                      rows={3}
                    />
                  )}
                </div>

                <div>
                  <Label htmlFor="station" className="text-xs">Station</Label>
                  <SearchableSelect
                    value={getStationValue(formData.station)}
                    onValueChange={(value) => {
                      const station = getStationFromCombined(value);
                      setFormData({ ...formData, station: station as Station });
                      // Save last used station to preferences
                      setPreference('finrec-modal-last-station', station);
                    }}
                    placeholder="Select station..."
                    options={createStationCategoryOptions()}
                    autoGroupByCategory={true}
                    getCategoryForValue={(value) => getCategoryFromCombined(value)}
                    className="h-8 text-sm"
                  />
                </div>

                <div className="space-y-2">
                  <Label className="text-xs">Financial Type</Label>
                  <div className="text-sm text-muted-foreground">
                    {isCompany ? 'Company' : 'Personal'}
                  </div>
                </div>
              </div>

              {/* Column 2: NATIVE (Financial Data) */}
              <div className="space-y-3">
                {/* <h3 className="text-sm font-semibold text-muted-foreground border-b pb-1">🧬 NATIVE</h3>*/}

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-2">
                    <Label htmlFor="cost" className="text-xs">Cost ($)</Label>
                    <NumericInput
                      id="cost"
                      value={formData.cost}
                      onChange={(value) => setFormData({ ...formData, cost: value })}
                      placeholder="0.00"
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="revenue" className="text-xs">Revenue ($)</Label>
                    <NumericInput
                      id="revenue"
                      value={formData.revenue}
                      onChange={(value) => setFormData({ ...formData, revenue: value })}
                      placeholder="0.00"
                      className="h-8 text-sm"
                    />
                  </div>
                </div>

              </div>

              {/* Column 3: AMBASSADORS */}
              <div className="space-y-3">
                {/* <h3 className="text-sm font-semibold text-muted-foreground border-b pb-1">🏛️ AMBASSADORS</h3>*/}

                <div>
                  <Label htmlFor="site" className="text-xs">Site</Label>
                  <SearchableSelect
                    value={formData.site}
                    onValueChange={(v) => setFormData({ ...formData, site: v })}
                    placeholder="Select site..."
                    options={createSiteOptionsWithCategories(sites)}
                    autoGroupByCategory={true}
                    className="h-8 text-sm"
                  />
                </div>


              </div>

              {/* Column 4: EMISSARIES (Collapsible) */}
              {emissaryColumnExpanded && (
                <div className="space-y-3">
                  {/* <h3 className="text-sm font-semibold text-muted-foreground border-b pb-1">📡 EMISSARIES</h3>*/}

                  {/* Customer Character - Emissary field for financial records */}
                  <div className="space-y-2">
                  <Label htmlFor="customer-character" className="text-xs">Counterparty</Label>
                  <div className="flex items-center justify-between">
                    <ModalToggleTooltip content={MODAL_TOGGLE_TOOLTIP_COPY.counterpartyRole}>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCounterpartyRole(formData.customerCharacterRole === CharacterRole.CUSTOMER ? CharacterRole.BENEFICIARY : CharacterRole.CUSTOMER)}
                        className="h-6 text-xs px-2"
                      >
                        {formData.customerCharacterRole}
                      </Button>
                    </ModalToggleTooltip>
                    <ModalToggleTooltip content={MODAL_TOGGLE_TOOLTIP_COPY.newExistingCounterparty}>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setFormData({ ...formData, isNewCustomer: !formData.isNewCustomer })}
                        className="h-6 text-xs px-2"
                      >
                        {formData.isNewCustomer ? 'New' : 'Existing'}
                      </Button>
                    </ModalToggleTooltip>
                  </div>
                    {formData.isNewCustomer ? (
                      <Input
                        id="customer-character"
                        value={formData.newCustomerName}
                        onChange={(e) => setFormData({ ...formData, newCustomerName: e.target.value })}
                        placeholder={formData.customerCharacterRole === CharacterRole.CUSTOMER ? 'New customer name' : 'New beneficiary name'}
                        className="h-8 text-sm"
                      />
                    ) : (
                      <SearchableSelect
                        value={formData.characterId || ''}
                        onValueChange={(value) => setFormData({ ...formData, characterId: value })}
                        options={getCustomerCharacterOptions()}
                        placeholder={formData.customerCharacterRole === CharacterRole.CUSTOMER ? 'Select customer' : 'Select beneficiary'}
                        autoGroupByCategory={true}
                        className="h-8 text-sm"
                        onCreate={(query) => setFormData({
                          ...formData,
                          isNewCustomer: true,
                          newCustomerName: query,
                          characterId: null
                        })}
                      />
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="output-item-type-subtype" className="text-xs">Item Type & SubType</Label>
                    <SearchableSelect
                      value={outputItemTypeSubType}
                      onValueChange={handleOutputItemTypeSubTypeChange}
                      placeholder="No Item Output"
                      options={[
                        { value: 'none:', label: 'No Item Output', category: 'None' },
                        ...createItemTypeSubTypeOptions()
                      ]}
                      className="h-8 text-sm"
                      autoGroupByCategory={true}
                      getCategoryForValue={(value) => {
                        if (value === 'none:') return 'None';
                        return getItemTypeFromCombined(value);
                      }}
                    />
                  </div>

                  {!!formData.outputItemType && (
                    <>

                      {/* Item Division - Row 1: Quantity, Unit Cost, Price, Auto */}
                      <div className="grid grid-cols-4 gap-2">
                        <div className="space-y-2">
                          <Label htmlFor="output-quantity" className="text-xs">Quantity</Label>
                          <NumericInput
                            id="output-quantity"
                            value={formData.outputQuantity}
                            onChange={(value) => setFormData({ ...formData, outputQuantity: value })}
                            min={1}
                            step={QUANTITY_STEP}
                            className="h-8 text-sm"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="output-unit-cost" className="text-xs">U. Cost $</Label>
                          <NumericInput
                            id="output-unit-cost"
                            value={formData.outputUnitCost}
                            onChange={(value) => setFormData({ ...formData, outputUnitCost: value })}
                            min={0}
                            step={PRICE_STEP}
                            className="h-8 text-sm"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="output-item-price" className="text-xs">Price $</Label>
                          <NumericInput
                            id="output-item-price"
                            value={formData.outputItemPrice}
                            onChange={(value) => setFormData({ ...formData, outputItemPrice: value })}
                            min={0}
                            step={PRICE_STEP}
                            className="h-8 text-sm"
                          />
                        </div>
                        <div className="flex items-end">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAutoCalculateUnitCost}
                            className="h-8 px-4 text-xs w-full"
                            title="Auto-calculate Unit Cost from Cost/Quantity and Price from Revenue/Quantity"
                          >
                            Auto
                          </Button>
                        </div>
                      </div>

                      {/* Item Division - Row 2: Target Site, Item Status */}
                      <div className="grid grid-cols-2 gap-2">
                        <SearchableSelect
                          value={formData.targetSite}
                          onValueChange={(value) => setFormData({ ...formData, targetSite: value })}
                          placeholder="Target Site"
                          options={createSiteOptionsWithCategories(sites)}
                          autoGroupByCategory={true}
                          className="h-8 text-sm"
                        />
                        <Select
                          value={outputItemStatus}
                          onValueChange={(value) => setOutputItemStatus(value as ItemStatus)}
                        >
                          <SelectTrigger className="h-8 text-sm">
                            <SelectValue placeholder="Status" />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.values(ItemStatus).map((status) => (
                              <SelectItem key={status} value={status}>
                                {getItemStatusLabel(status)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-2">
                        <ItemNameField
                          value={formData.outputItemName}
                          onChange={(value) => setFormData({ ...formData, outputItemName: value })}
                          placeholder="Item name"
                          items={existingItems}
                          selectedItemId={selectedItemId}
                          onItemSelect={handleItemSelect}
                          isNewItem={formData.isNewItem}
                          onNewItemToggle={handleNewItemChange}
                          label="Item Name"
                          sites={sites}
                        />
                        <div>
                          <Label htmlFor="output-item-collection" className="text-xs">Collection</Label>
                          <Select
                            value={formData.outputItemCollection || 'none'}
                            onValueChange={(value) => setFormData({ ...formData, outputItemCollection: value === 'none' ? undefined : value as Collection })}
                          >
                            <SelectTrigger className="h-8 text-sm">
                              <SelectValue placeholder="Uncategorized" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">Uncategorized</SelectItem>
                              {Object.values(Collection).map((collection) => (
                                <SelectItem key={collection} value={collection}>
                                  {getCollectionLabel(collection)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

          </div>
          <DialogFooter className="flex items-center justify-between w-full px-6 pb-6 pt-4 border-t">
            <div className="flex items-center gap-2 flex-wrap">
              {record && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowDeleteModal(true)}
                  className="h-8 text-xs text-destructive hover:bg-destructive/10 border-destructive/20 mr-4"
                >
                  Delete
                </Button>
              )}

              {record && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowDatesModal(true)}
                    className="h-8 text-xs bg-secondary/50"
                  >
                    <CalendarIcon className="w-3 h-3 mr-2" />
                    Timeline
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowRelationshipsModal(true)}
                    className="h-8 text-xs bg-secondary/50"
                  >
                    <Network className="w-3 h-3 mr-2" />
                    Links
                  </Button>
                </>
              )}

              {/* Status Selector */}
              <div className="flex items-center gap-2">
                <Label htmlFor="financial-status" className="text-xs">Status:</Label>
                <Select
                  value={formData.status}
                  onValueChange={(value) => {
                    setFormData(prev => ({ ...prev, status: value as FinancialStatus }));
                  }}
                >
                  <SelectTrigger className="h-8 w-28 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={FinancialStatus.PENDING}>PENDING</SelectItem>
                    <SelectItem value={FinancialStatus.DONE}>DONE</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                variant="outline"
                onClick={toggleEmissaryColumn}
                className={`h-8 text-xs ${emissaryColumnExpanded ? 'bg-transparent text-white' : 'bg-muted text-muted-foreground'}`}
              >
                More
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)} className="h-8 text-xs" disabled={isSaving}>
                Cancel
              </Button>
              <Button onClick={handleSave} disabled={!formData.name.trim() || isSaving} className="h-8 text-xs">
                {isSaving ? 'Saving...' : (record ? 'Update' : 'Create')} Financial Record
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename (same field as Name below; quick edit from header) */}
      <Dialog open={showNameSubModal} onOpenChange={setShowNameSubModal}>
        <DialogContent zIndexLayer={'MODALS'} className="max-w-md">
          <DialogHeader>
            <DialogTitle>Rename financial record</DialogTitle>
            <DialogDescription>Set the display name for this record.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="fin-name-draft" className="text-xs">Name</Label>
            <Input
              id="fin-name-draft"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Record name"
              className="h-8 text-sm"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNameSubModal(false)} className="h-8 text-xs">
              Cancel
            </Button>
            <Button
              className="h-8 text-xs"
              disabled={!nameDraft.trim()}
              onClick={() => {
                const next = nameDraft.trim();
                if (!next) return;
                setFormData((prev) => ({ ...prev, name: next }));
                setShowNameSubModal(false);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Modal */}
      {showDeleteModal && (
        <DeleteModal
          open={showDeleteModal}
          onOpenChange={setShowDeleteModal}
          entityType={EntityType.FINANCIAL}
          entities={record ? [record] : []}
          onComplete={() => {
            setShowDeleteModal(false);
            onOpenChange(false);
            onDelete?.();
          }}
        />
      )}

      {/* Links Relationships Modal */}
      {record && showRelationshipsModal && (
        <LinksRelationshipsModal
          entity={{ type: EntityType.FINANCIAL, id: record.id, name: record.name }}
          open={showRelationshipsModal}
          onClose={() => setShowRelationshipsModal(false)}
        />
      )}

      {/* --- Dates & Activity Submodal --- */}
      <DatesSubmodal
        open={showDatesModal}
        onOpenChange={setShowDatesModal}
        entityMode="financial"
        entityId={record?.id ? `data:financial:${record.id}` : undefined}
        createdAt={record?.createdAt}
        doneAt={localDoneAt}
        collectedAt={undefined}
        currentStatus={formData.status}
        onDatesChange={handleDatesUpdate}
      />

      <ConfirmationModal
        open={showDuplicateModal}
        onOpenChange={setShowDuplicateModal}
        title="Duplicate Financial Record Detected"
        description={`A similar record already exists (${duplicateErrorMessage}). Is this intentional?`}
        confirmText="Force Save"
        cancelText="Cancel"
        variant="destructive"
        onConfirm={async () => {
          if (pendingDuplicateRecord) {
            try {
              // Force Save
              await onSave(pendingDuplicateRecord, true);
              dispatchEntityUpdated(entityTypeToKind(EntityType.FINANCIAL));
              setShowDuplicateModal(false);
              onOpenChange(false);
            } catch (error) {
              console.error('Force save failed:', error);
              // alert(error instanceof Error ? error.message : 'Force save failed');
            }
          }
        }}
        onCancel={() => setShowDuplicateModal(false)}
      />
    </>
  );
}
