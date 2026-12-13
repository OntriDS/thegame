export type TaskCounterpartyCommand = {
  id: string;
  role: 'customer' | 'beneficiary';
};

/** Validate the transient command used to create or reconcile TASK_CHARACTER Links. */
export function normalizeTaskCounterpartyCommand(value: unknown): TaskCounterpartyCommand | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('TASK_COUNTERPARTY_INVALID: __counterparty must be null or an object containing exactly id and role.');
  }

  const command = value as Record<string, unknown>;
  const unsupported = Object.keys(command).filter((key) => key !== 'id' && key !== 'role');
  if (unsupported.length > 0) {
    throw new Error(`TASK_COUNTERPARTY_INVALID: unsupported __counterparty fields: ${unsupported.join(', ')}. Use exactly id and role.`);
  }
  if (typeof command.id !== 'string' || !command.id.trim()) {
    throw new Error('TASK_COUNTERPARTY_INVALID: __counterparty.id must be a non-empty Character ID.');
  }
  if (command.role !== 'customer' && command.role !== 'beneficiary') {
    throw new Error('TASK_COUNTERPARTY_INVALID: __counterparty.role must be customer or beneficiary.');
  }

  return { id: command.id.trim(), role: command.role };
}
