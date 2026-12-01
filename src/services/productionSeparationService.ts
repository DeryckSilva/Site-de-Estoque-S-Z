import {
  appendWorkbookTableRow,
  deleteWorkbookTableRow,
  isSharePointWorkbookConfigured,
  listWorkbookTableRows,
  replaceWorkbookTableRow,
  separationWorkbookTables,
} from './sharePointWorkbook';
import type {
  CompletedProductionSeparation,
  NewProductionEquipmentSwap,
  ProductionEquipmentSwap,
  ProductionSeparationRecord,
  SeparationOrderDetails,
  SeparatedEquipment,
  SharedProductionSeparation,
} from '../types/productionSeparation';

const LOCAL_CURRENT_KEY = 'kiraso_production_separation_current';
const LOCAL_HISTORY_KEY = 'kiraso_production_separation_history';
const LOCAL_SWAPS_KEY = 'kiraso_production_equipment_swaps';
const MAX_EXCEL_CELL_LENGTH = 32_767;

function readLocalRows<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalRows<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value));
}

function createLocalHistoryRecord(record: ProductionSeparationRecord): CompletedProductionSeparation {
  return {
    id: crypto.randomUUID(),
    orderNumber: record.orderNumber,
    clientName: record.clientName,
    finalizedAt: new Date().toISOString(),
    data: record,
  };
}

function isQuantity(value: unknown): value is number | string {
  return typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function isSeparatedEquipment(value: unknown): value is SeparatedEquipment {
  if (!value || typeof value !== 'object') return false;
  const line = value as Partial<SeparatedEquipment>;
  return typeof line.id === 'string' &&
    typeof line.equipmentType === 'string' &&
    typeof line.serialNumber === 'string' &&
    typeof line.ccid === 'string' &&
    typeof line.terminalColor === 'string' &&
    typeof line.terminalSize === 'string' &&
    typeof line.terminalDiameter === 'string' &&
    isQuantity(line.terminalQuantity) &&
    typeof line.batteryType === 'string' &&
    typeof line.kraftBoxType === 'string' &&
    isQuantity(line.kraftQuantity) &&
    typeof line.box3dType === 'string' &&
    isQuantity(line.box3dQuantity) &&
    typeof line.magnetType === 'string' &&
    isQuantity(line.magnetQuantity) &&
    typeof line.productionDeliveryDate === 'string' &&
    typeof line.productionResponsible === 'string';
}

function isSeparationRecord(value: unknown): value is ProductionSeparationRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<ProductionSeparationRecord>;
  const details = record.orderDetails as Partial<SeparationOrderDetails> | undefined;
  return typeof record.id === 'string' &&
    typeof record.orderNumber === 'string' &&
    typeof record.clientName === 'string' &&
    (details === undefined || (
      typeof details === 'object' &&
      details !== null &&
      typeof details.requestedQuantity === 'number' &&
      Number.isFinite(details.requestedQuantity) &&
      details.requestedQuantity >= 0 &&
      typeof details.productType === 'string' &&
      typeof details.operator === 'string' &&
      typeof details.equipmentModel === 'string' &&
      typeof details.modelVariation === 'string' &&
      typeof details.colorVariation === 'string' &&
      typeof details.businessType === 'string' &&
      typeof details.deliveryType === 'string' &&
      typeof details.requestDate === 'string' &&
      typeof details.expectedDeliveryDate === 'string'
    )) &&
    typeof record.separatedBy === 'string' &&
    typeof record.deliveryResponsible === 'string' &&
    typeof record.separationDate === 'string' &&
    Array.isArray(record.equipment) &&
    record.equipment.every(isSeparatedEquipment);
}

function cellValue(row: unknown, index: number): unknown {
  return Array.isArray(row) ? row[index] : undefined;
}

function cellText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function timestampText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date((value - 25_569) * 86_400_000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return '';
}

function dateOnlyText(value: unknown): string {
  const text = timestampText(value);
  return text ? text.slice(0, 10) : '';
}

function parseJsonCell(value: unknown, errorMessage: string): unknown {
  if (typeof value !== 'string' || value.length > MAX_EXCEL_CELL_LENGTH) {
    throw new Error(errorMessage);
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error(errorMessage);
  }
}

function serializeJsonCell(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized.length > MAX_EXCEL_CELL_LENGTH) {
    throw new Error('Os dados desta separação excedem o limite de uma célula do Excel. Reduza a quantidade ou divida a separação.');
  }
  return serialized;
}

function parseSharedRecord(value: unknown): SharedProductionSeparation {
  if (!value || typeof value !== 'object') {
    throw new Error('A planilha retornou um registro de separação inválido.');
  }
  const row = value as {
    id?: unknown;
    revision?: unknown;
    data?: unknown;
    updated_at?: unknown;
  };
  const revision = Number(row.revision);
  if (
    typeof row.id !== 'string' ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    !isSeparationRecord(row.data) ||
    row.data.id !== row.id ||
    typeof row.updated_at !== 'string'
  ) {
    throw new Error('A planilha retornou um registro de separação inválido.');
  }
  return { ...row.data, revision, updatedAt: row.updated_at };
}

function parseWorkbookCurrentRow(row: { values: unknown[][] }): SharedProductionSeparation {
  const values = row.values[0];
  return parseSharedRecord({
    id: cellText(cellValue(values, 0)),
    revision: cellValue(values, 1),
    data: parseJsonCell(
      cellValue(values, 2),
      'A planilha contém dados inválidos na sequência atual.',
    ),
    updated_at: timestampText(cellValue(values, 3)),
  });
}

function parseHistoryRecord(value: unknown): CompletedProductionSeparation {
  if (!value || typeof value !== 'object') {
    throw new Error('A planilha retornou um item inválido no histórico de separações.');
  }
  const row = value as {
    id?: unknown;
    order_number?: unknown;
    client_name?: unknown;
    finalized_at?: unknown;
    data?: unknown;
  };
  if (
    typeof row.id !== 'string' ||
    typeof row.order_number !== 'string' ||
    typeof row.client_name !== 'string' ||
    typeof row.finalized_at !== 'string' ||
    !isSeparationRecord(row.data) ||
    row.data.orderNumber !== row.order_number
  ) {
    throw new Error('A planilha retornou um item inválido no histórico de separações.');
  }
  return {
    id: row.id,
    orderNumber: row.order_number,
    clientName: row.client_name,
    finalizedAt: row.finalized_at,
    data: row.data,
  };
}

function parseWorkbookHistoryRow(row: { values: unknown[][] }): CompletedProductionSeparation {
  const values = row.values[0];
  return parseHistoryRecord({
    id: cellText(cellValue(values, 0)),
    order_number: cellText(cellValue(values, 1)),
    client_name: cellText(cellValue(values, 2)),
    finalized_at: timestampText(cellValue(values, 3)),
    data: parseJsonCell(
      cellValue(values, 4),
      'A planilha contém dados inválidos no histórico de separações.',
    ),
  });
}

function parseEquipmentSwap(value: unknown): ProductionEquipmentSwap {
  if (!value || typeof value !== 'object') {
    throw new Error('A planilha retornou um registro de troca inválido.');
  }
  const row = value as {
    id?: unknown;
    order_number?: unknown;
    client_name?: unknown;
    equipment_type?: unknown;
    component?: unknown;
    previous_value?: unknown;
    new_value?: unknown;
    responsible?: unknown;
    swapped_on?: unknown;
  };
  if (
    typeof row.id !== 'string' ||
    typeof row.order_number !== 'string' ||
    typeof row.client_name !== 'string' ||
    typeof row.equipment_type !== 'string' ||
    (row.component !== 'serial' && row.component !== 'ccid') ||
    typeof row.previous_value !== 'string' ||
    typeof row.new_value !== 'string' ||
    typeof row.responsible !== 'string' ||
    typeof row.swapped_on !== 'string'
  ) {
    throw new Error('A planilha retornou um registro de troca inválido.');
  }
  return {
    id: row.id,
    orderNumber: row.order_number,
    clientName: row.client_name,
    equipmentType: row.equipment_type,
    component: row.component,
    previousValue: row.previous_value,
    newValue: row.new_value,
    responsible: row.responsible,
    swappedOn: row.swapped_on,
  };
}

function parseWorkbookSwapRow(row: { values: unknown[][] }): ProductionEquipmentSwap {
  const values = row.values[0];
  return parseEquipmentSwap({
    id: cellText(cellValue(values, 0)),
    order_number: cellText(cellValue(values, 1)),
    client_name: cellText(cellValue(values, 2)),
    equipment_type: cellText(cellValue(values, 3)),
    component: cellText(cellValue(values, 4)),
    previous_value: cellText(cellValue(values, 5)),
    new_value: cellText(cellValue(values, 6)),
    responsible: cellText(cellValue(values, 7)),
    swapped_on: dateOnlyText(cellValue(values, 8)),
  });
}

function serializeSeparation(record: SharedProductionSeparation): string {
  const { revision: _revision, updatedAt: _updatedAt, ...data } = record;
  return serializeJsonCell(data);
}

function workbookCurrentValues(record: SharedProductionSeparation): unknown[] {
  return [
    record.id,
    record.revision,
    serializeSeparation(record),
    record.updatedAt,
  ];
}

function workbookHistoryValues(record: SharedProductionSeparation, id: string, finalizedAt: string): unknown[] {
  return [
    id,
    record.orderNumber,
    record.clientName,
    finalizedAt,
    serializeJsonCell(record),
  ];
}

function localCurrentRows(): Array<{
  id: string;
  revision: number;
  data: ProductionSeparationRecord;
  updated_at: string;
}> {
  return readLocalRows(LOCAL_CURRENT_KEY, []);
}

export async function listProductionSeparations(): Promise<SharedProductionSeparation[]> {
  if (!isSharePointWorkbookConfigured) {
    return localCurrentRows().map((row) => parseSharedRecord({
      id: row.id,
      revision: row.revision,
      data: row.data,
      updated_at: row.updated_at,
    }));
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.current);
  const records = rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map(parseWorkbookCurrentRow);
  if (new Set(records.map((record) => record.id)).size !== records.length) {
    throw new Error('A planilha contém mais de uma versão da sequência atual. Não alterei os registros.');
  }
  return records;
}

export async function listCompletedProductionSeparations(): Promise<CompletedProductionSeparation[]> {
  if (!isSharePointWorkbookConfigured) {
    const rows = readLocalRows<Array<{
      id: string;
      order_number: string;
      client_name: string;
      finalized_at: string;
      data: ProductionSeparationRecord;
    }>>(LOCAL_HISTORY_KEY, []);
    return rows.map((row) => ({
      id: row.id,
      orderNumber: row.order_number,
      clientName: row.client_name,
      finalizedAt: row.finalized_at,
      data: row.data,
    }));
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.history);
  return rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map(parseWorkbookHistoryRow)
    .sort((left, right) => right.finalizedAt.localeCompare(left.finalizedAt));
}

export async function listProductionEquipmentSwaps(): Promise<ProductionEquipmentSwap[]> {
  if (!isSharePointWorkbookConfigured) {
    const rows = readLocalRows<ProductionEquipmentSwap[]>(LOCAL_SWAPS_KEY, []);
    return [...rows].sort((left, right) => right.swappedOn.localeCompare(left.swappedOn));
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.swaps);
  return rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map(parseWorkbookSwapRow)
    .sort((left, right) => right.swappedOn.localeCompare(left.swappedOn));
}

export async function finalizeProductionSeparation(
  record: SharedProductionSeparation,
): Promise<string> {
  if (!isSharePointWorkbookConfigured) {
    const history = readLocalRows<Array<{
      id: string;
      order_number: string;
      client_name: string;
      finalized_at: string;
      data: ProductionSeparationRecord;
    }>>(LOCAL_HISTORY_KEY, []);
    const finalized = createLocalHistoryRecord(record);
    const nextHistory = [...history, {
      id: finalized.id,
      order_number: finalized.orderNumber,
      client_name: finalized.clientName,
      finalized_at: finalized.finalizedAt,
      data: finalized.data,
    }];
    writeLocalRows(LOCAL_HISTORY_KEY, nextHistory);
    writeLocalRows(LOCAL_CURRENT_KEY, []);
    return finalized.id;
  }

  const activeRows = await listWorkbookTableRows(separationWorkbookTables.current);
  const activeRow = activeRows.find((row) => cellText(cellValue(row.values[0], 0)) === record.id);
  if (!activeRow) {
    throw new Error('A sequência atual não está mais na planilha. Atualize a tela antes de finalizar.');
  }
  const activeRecord = parseWorkbookCurrentRow(activeRow);
  if (activeRecord.revision !== record.revision) {
    throw new Error('A sequência foi alterada por outra pessoa. Atualize a tela antes de finalizar.');
  }

  const historyRows = await listWorkbookTableRows(separationWorkbookTables.history);
  const existingHistory = historyRows
    .filter((row) => cellText(cellValue(row.values[0], 1)) === record.orderNumber)
    .map(parseWorkbookHistoryRow)
    .find((history) =>
      history.data.id === record.id &&
      Number((history.data as SharedProductionSeparation).revision) === record.revision &&
      (history.data as SharedProductionSeparation).updatedAt === record.updatedAt
    );
  const historyId = existingHistory?.id ?? crypto.randomUUID();

  if (!existingHistory) {
    await appendWorkbookTableRow(
      separationWorkbookTables.history,
      workbookHistoryValues(record, historyId, new Date().toISOString()),
    );
  }
  await deleteWorkbookTableRow(separationWorkbookTables.current, activeRow.index);
  return historyId;
}

export async function createProductionSeparation(
  record: ProductionSeparationRecord,
): Promise<SharedProductionSeparation> {
  const updatedAt = new Date().toISOString();
  if (!isSharePointWorkbookConfigured) {
    const nextRow = {
      id: record.id,
      revision: 0,
      data: record,
      updated_at: updatedAt,
    };
    writeLocalRows(LOCAL_CURRENT_KEY, [nextRow]);
    return parseSharedRecord(nextRow);
  }

  const sharedRecord: SharedProductionSeparation = { ...record, revision: 0, updatedAt };
  const existing = (await listWorkbookTableRows(separationWorkbookTables.current))
    .find((row) => cellText(cellValue(row.values[0], 0)) === record.id);
  if (existing) {
    throw new Error('Já existe uma sequência atual. Atualize a tela antes de criar outra.');
  }
  await appendWorkbookTableRow(
    separationWorkbookTables.current,
    workbookCurrentValues(sharedRecord),
  );
  return sharedRecord;
}

export async function saveProductionSeparation(
  record: SharedProductionSeparation,
): Promise<SharedProductionSeparation> {
  if (!isSharePointWorkbookConfigured) {
    const nextRow = {
      id: record.id,
      revision: record.revision + 1,
      data: record,
      updated_at: new Date().toISOString(),
    };
    writeLocalRows(LOCAL_CURRENT_KEY, [nextRow]);
    return parseSharedRecord(nextRow);
  }

  const rows = await listWorkbookTableRows(separationWorkbookTables.current);
  const existing = rows.find((row) => cellText(cellValue(row.values[0], 0)) === record.id);
  if (!existing) {
    throw new Error('A sequência atual não está mais na planilha. Atualize a tela antes de salvar.');
  }
  const current = parseWorkbookCurrentRow(existing);
  if (current.revision !== record.revision) {
    throw new Error('Este pedido foi alterado em outro computador. Atualize a página antes de salvar novamente.');
  }

  const saved: SharedProductionSeparation = {
    ...record,
    revision: record.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  await replaceWorkbookTableRow(
    separationWorkbookTables.current,
    existing.index,
    workbookCurrentValues(saved),
  );
  return saved;
}

export function parseRealtimeProductionSeparation(value: unknown): SharedProductionSeparation {
  return parseSharedRecord(value);
}

export async function createProductionEquipmentSwap(
  swap: NewProductionEquipmentSwap,
): Promise<ProductionEquipmentSwap> {
  const orderNumber = swap.orderNumber.trim();
  const previousValue = swap.previousValue.trim();
  const newValue = swap.newValue.trim();
  if (!orderNumber || !previousValue || !newValue) {
    throw new Error('Preencha o pedido, o valor antigo e o novo valor.');
  }
  if (previousValue === newValue) {
    throw new Error('O valor novo precisa ser diferente do valor antigo.');
  }

  const normalized: ProductionEquipmentSwap = {
    id: crypto.randomUUID(),
    orderNumber,
    clientName: swap.clientName.trim(),
    equipmentType: swap.equipmentType.trim(),
    component: swap.component,
    previousValue,
    newValue,
    responsible: swap.responsible.trim(),
    swappedOn: swap.swappedOn,
  };

  if (!isSharePointWorkbookConfigured) {
    const swaps = readLocalRows<ProductionEquipmentSwap[]>(LOCAL_SWAPS_KEY, []);
    writeLocalRows(LOCAL_SWAPS_KEY, [...swaps, normalized]);
    return normalized;
  }

  await appendWorkbookTableRow(separationWorkbookTables.swaps, [
    normalized.id,
    normalized.orderNumber,
    normalized.clientName,
    normalized.equipmentType,
    normalized.component,
    normalized.previousValue,
    normalized.newValue,
    normalized.responsible,
    normalized.swappedOn,
  ]);
  return normalized;
}
