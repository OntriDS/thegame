import { createHash } from 'node:crypto';
import {
  getCharacterById, getContractById, getFinancialConversionRates, getItemById, getSiteById,
} from '@/data-store/datastore';
import { getLinksFor } from '@/links/link-registry';
import { DEFAULT_CURRENCY_EXCHANGE_RATES } from '@/lib/constants/financial-constants';
import { buildAutoSaleName } from '@/lib/utils/sale-auto-name-utils';
import type { Money, SaleLine, Payment } from '@/types/entities';
import { ContractStatus, EntityType, ItemStatus, LinkType, PaymentMethod, SaleStatus, SaleType, SiteStatus } from '@/types/enums';

export class BoothInputError extends Error {}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BoothInputError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new BoothInputError(`${label} is required.`);
  return value.trim();
}

function integer(value: bigint, label: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new BoothInputError(`${label} is too large.`);
  return Number(value);
}

function usd(minorUnits: bigint): Money {
  integer(minorUnits, 'USD amount');
  return { currency: 'USD', minorUnits: String(minorUnits) };
}

function decimal(value: unknown, label: string): { units: bigint; scale: bigint; raw: string } {
  const raw = text(value, label);
  const match = /^(\d{1,13})(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) throw new BoothInputError(`${label} must be a non-negative decimal string.`);
  const fraction = match[2] ?? '';
  return { units: BigInt(match[1] + fraction), scale: BigInt(10 ** fraction.length), raw };
}

async function getRate() {
  let configured: unknown;
  try {
    configured = (await getFinancialConversionRates())?.colonesToUsd;
  } catch {
    return { value: 500, source: 'booth-fallback' };
  }
  if (configured == null) {
    return { value: DEFAULT_CURRENCY_EXCHANGE_RATES.colonesToUsd, source: 'application-default' };
  }
  if (typeof configured !== 'number' || !Number.isFinite(configured) || configured <= 0 ||
      !/^(\d{1,13})(?:\.\d{1,6})?$/.test(String(configured))) {
    return { value: 500, source: 'booth-fallback' };
  }
  return { value: configured, source: 'configured' };
}

async function resolveContract(ownerId: string, partnerId: string | null) {
  if (!partnerId) return null;
  const [ownerLinks, partnerLinks] = await Promise.all([
    getLinksFor({ type: EntityType.CHARACTER, id: ownerId }),
    getLinksFor({ type: EntityType.CHARACTER, id: partnerId }),
  ]);
  const idsFor = (links: Awaited<ReturnType<typeof getLinksFor>>, characterId: string, role: string) =>
    links.filter(link => link.linkType === LinkType.CHARACTER_CONTRACT &&
      link.source.type === EntityType.CHARACTER && link.source.id === characterId &&
      link.target.type === EntityType.CONTRACT && link.relationship === role).map(link => link.target.id);
  const ownerIds = new Set(idsFor(ownerLinks, ownerId, 'owner'));
  const sharedIds = [...new Set(idsFor(partnerLinks, partnerId, 'counterparty'))].filter(id => ownerIds.has(id));
  const contracts = (await Promise.all(sharedIds.map(getContractById)))
    .filter(contract => contract?.status === ContractStatus.ACTIVE);
  if (contracts.length !== 1 || !contracts[0]) {
    throw new BoothInputError('The booth owner and partner must have exactly one active contract.');
  }
  const contract = contracts[0];
  return {
    id: contract.id,
    clauses: contract.clauses.map(({ type, companyShare, partnerShare }) => ({ type, companyShare, partnerShare })),
  };
}

/** Build canonical V1 Sale inputs without writing a Sale or its effects. */
export async function prepareNativeBoothSale(value: unknown) {
  const input = record(value, 'booth');
  const siteId = text(input.siteId, 'siteId');
  const ownerId = text(input.ownerCharacterId, 'ownerCharacterId');
  const partnerId = input.partnerCharacterId == null ? null : text(input.partnerCharacterId, 'partnerCharacterId');
  if (ownerId === partnerId) throw new BoothInputError('Owner and partner must be different Characters.');
  const date = text(input.saleDate, 'saleDate');
  const saleDate = new Date(date);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(date) || !Number.isFinite(saleDate.getTime()) ||
      saleDate.toISOString().slice(0, 19) !== date.slice(0, 19)) {
    throw new BoothInputError('saleDate must be a valid UTC timestamp ending in Z.');
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 100) {
    throw new BoothInputError('Provide 1 to 100 booth lines.');
  }

  const [site, owner, partner, contract, rate] = await Promise.all([
    getSiteById(siteId), getCharacterById(ownerId), partnerId ? getCharacterById(partnerId) : null,
    resolveContract(ownerId, partnerId), getRate(),
  ]);
  if (site?.status !== SiteStatus.ACTIVE) throw new BoothInputError('The booth Site must exist and be active.');
  if (!owner || (partnerId && !partner)) throw new BoothInputError('The booth owner and partner must be existing Characters.');

  const ratio = decimal(String(rate.value), 'CRC rate');
  const toMinor = (amount: ReturnType<typeof decimal>, currency: 'USD' | 'CRC') => {
    const numerator = amount.units * BigInt(100) * (currency === 'CRC' ? ratio.scale : BigInt(1));
    const denominator = amount.scale * (currency === 'CRC' ? ratio.units : BigInt(1));
    return (numerator + denominator / BigInt(2)) / denominator;
  };
  const paymentTotals = new Map<PaymentMethod, bigint>();
  const inventory = new Map<string, number>();
  let gross = BigInt(0);
  const lines: SaleLine[] = input.lines.map((entry, index) => {
    const label = `lines[${index}]`;
    const line = record(entry, label);
    if (!Array.isArray(line.receipts) || !line.receipts.length || line.receipts.length > 20) {
      throw new BoothInputError(`${label}.receipts must contain 1 to 20 receipts.`);
    }
    let lineMinor = BigInt(0);
    const native = { USD: BigInt(0), CRC: BigInt(0) };
    const expressions = { USD: [] as string[], CRC: [] as string[] };
    for (const entry of line.receipts) {
      const receipt = record(entry, `${label} receipt`);
      const currency = receipt.currency;
      if (currency !== 'USD' && currency !== 'CRC') throw new BoothInputError(`${label} receipt currency must be USD or CRC.`);
      const amount = decimal(receipt.amount, `${label} receipt amount`);
      if (amount.units <= BigInt(0) || amount.scale > BigInt(100)) {
        throw new BoothInputError(`${label} receipt amount must be positive with at most two decimal places.`);
      }
      const method = receipt.method ?? (currency === 'CRC' ? PaymentMethod.FIAT_CRC : PaymentMethod.FIAT_USD);
      if (!Object.values(PaymentMethod).includes(method as PaymentMethod) ||
          (method === PaymentMethod.FIAT_CRC && currency !== 'CRC') ||
          (method === PaymentMethod.FIAT_USD && currency !== 'USD')) {
        throw new BoothInputError(`${label} receipt has an invalid payment method for its currency.`);
      }
      const minor = toMinor(amount, currency);
      if (minor <= BigInt(0)) throw new BoothInputError(`${label} receipt rounds to zero USD cents.`);
      const paymentMethod = method as PaymentMethod;
      paymentTotals.set(paymentMethod, (paymentTotals.get(paymentMethod) ?? BigInt(0)) + minor);
      lineMinor += minor;
      native[currency] += amount.units * BigInt(100) / amount.scale;
      expressions[currency].push(typeof receipt.expression === 'string' && receipt.expression.trim()
        ? receipt.expression.trim() : amount.raw);
    }
    gross += lineMinor;
    const settlement = {
      totalUSD: integer(native.USD, 'native USD total') / 100,
      totalCRC: integer(native.CRC, 'native CRC total') / 100,
      usdExpression: expressions.USD.join('+'),
      crcExpression: expressions.CRC.join('+'),
    };
    const base = { lineId: `line-${index + 1}`, description: typeof line.description === 'string' ? line.description : undefined };
    if (line.kind === 'service') {
      if (!partnerId) throw new BoothInputError(`${label} partner service requires a partner Character.`);
      return {
        ...base, kind: 'service', station: 'booth-sales', revenue: usd(lineMinor),
        settlement: { ...settlement, partnerId, category: text(line.category, `${label}.category`) },
      };
    }
    if (line.kind !== 'item') throw new BoothInputError(`${label}.kind must be item or service.`);
    const itemId = text(line.itemId, `${label}.itemId`);
    const price = text(line.unitPriceMinorUnits, `${label}.unitPriceMinorUnits`);
    if (!/^\d{1,15}$/.test(price) || BigInt(price) <= BigInt(0)) {
      throw new BoothInputError(`${label}.unitPriceMinorUnits must be a positive integer string.`);
    }
    const unitMinor = BigInt(price);
    const quantity = integer(lineMinor / unitMinor, `${label} quantity`);
    if (quantity < 1 || lineMinor % unitMinor !== BigInt(0) || (line.quantity !== undefined && line.quantity !== quantity)) {
      throw new BoothInputError(`${label} receipts do not match a whole quantity at the unit price.`);
    }
    inventory.set(itemId, (inventory.get(itemId) ?? 0) + quantity);
    return { ...base, kind: 'item', itemId, quantity, unitPrice: usd(unitMinor), settlement };
  });

  const stock = await Promise.all([...inventory].map(async ([itemId, quantity]) => {
    const item = await getItemById(itemId);
    if (item?.status !== ItemStatus.FOR_SALE) throw new BoothInputError(`Item ${itemId} is not available for sale.`);
    return { itemId, name: item.name, quantity, stock: (item.stock ?? []).map(({ siteId, quantity }) => ({ siteId, quantity })) };
  }));
  const boothCost = input.boothFee === undefined ? BigInt(0) : (() => {
    const fee = record(input.boothFee, 'boothFee');
    if (fee.currency !== 'USD' && fee.currency !== 'CRC') throw new BoothInputError('boothFee currency must be USD or CRC.');
    const amount = decimal(fee.amount, 'boothFee.amount');
    if (amount.scale > BigInt(100)) throw new BoothInputError('boothFee.amount must have at most two decimal places.');
    return toMinor(amount, fee.currency);
  })();
  const payments: Payment[] = [...paymentTotals].map(([method, minor]) => ({ method, amount: usd(minor) }));
  const command = {
    name: buildAutoSaleName(SaleType.BOOTH, siteId, saleDate, [site]),
    description: 'Feria / Booth Sale',
    type: SaleType.BOOTH,
    status: SaleStatus.CHARGED,
    saleDate: saleDate.toISOString(),
    __saleRelations: { siteId, ownerId, partnerId },
    lines, payments,
    totals: { subtotal: usd(gross), totalRevenue: usd(gross) },
    context: { boothCost: usd(boothCost), contractId: contract?.id ?? null },
  };
  const preview = { command, rate, contract, stock };
  const previewId = createHash('sha256').update(JSON.stringify(preview)).digest('hex');
  return { ...preview, previewId };
}
