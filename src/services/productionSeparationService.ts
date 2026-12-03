import {
  appendWorkbookTableRow,
  clearWorkbookTableRow,
  excelColumnName,
  isSharePointWorkbookConfigured,
  listWorkbookTableRows,
  listWorkbookWorksheetValues,
  replaceWorkbookTableRow,
  separationWorkbookTables,
  writeWorkbookWorksheetRanges,
} from './sharePointWorkbook';
import type {
  CompletedProductionSeparation,
  NewProductionEquipmentSwap,
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSupportRequest,
  ProductionEquipmentSwap,
  ProductionSeparationRecord,
  SeparationOrderDetails,
  SeparatedEquipment,
  SharedProductionSeparation,
} from '../types/productionSeparation';

const LOCAL_CURRENT_KEY = 'kiraso_production_separation_current';
const LOCAL_HISTORY_KEY = 'kiraso_production_separation_history';
const LOCAL_SWAPS_KEY = 'kiraso_production_equipment_swaps';
const LOCAL_SUPPORT_KEY = 'kiraso_production_equipment_support_n2';
const LOCAL_SUPPORT_REQUESTS_KEY = 'kiraso_production_equipment_support_requests_n2';
const LEGACY_HISTORY_SHEET = 'BD';
const LEGACY_HISTORY_CACHE_MS = 15_000;
const MAX_EXCEL_CELL_LENGTH = 32_767;
const COMPACT_SEPARATION_FORMAT = 'sz-production-separation-v1';
const LEGACY_SEPARATION_ID_HEADER = 'ID da separação';
const LEGACY_MANUAL_ID_PREFIX = 'MANUAL:';

type CompactEquipmentRow = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  number | string,
  string,
  string,
  number | string,
  string,
  number | string,
  string,
  number | string,
  string,
  string,
];

interface LegacyWorkbookHistory {
  separations: CompletedProductionSeparation[];
  swaps: ProductionEquipmentSwap[];
}

class LegacySeparationIdCollisionError extends Error {
  constructor() {
    super('O ID de arquivamento já está associado a outro pedido na aba BD.');
    this.name = 'LegacySeparationIdCollisionError';
  }
}

let legacyWorkbookHistoryCache: { loadedAt: number; history: LegacyWorkbookHistory } | null = null;
let legacyWorkbookHistoryRequest: Promise<LegacyWorkbookHistory> | null = null;
let legacyWorkbookHistoryVersion = 0;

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
    (record.archiveId === undefined || typeof record.archiveId === 'string') &&
    typeof record.orderNumber === 'string' &&
    typeof record.clientName === 'string' &&
    (record.manual === undefined || typeof record.manual === 'boolean') &&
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

function splitLegacyValues(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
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

function normalizeHeader(value: unknown): string {
  return cellText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function legacyHeaderIndex(headers: unknown[], name: string): number {
  const index = headers.findIndex((value) => normalizeHeader(value) === normalizeHeader(name));
  if (index < 0) throw new Error(`A aba BD não contém a coluna "${name}".`);
  return index;
}

function isValidLegacyDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateForExcelSerial(value: string): string | null {
  const text = value.trim();
  if (isValidLegacyDate(text)) return text;

  const brazilianDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|[ T])/.exec(text);
  if (brazilianDate) {
    const isoDate = `${brazilianDate[3]}-${brazilianDate[2].padStart(2, '0')}-${brazilianDate[1].padStart(2, '0')}`;
    return isValidLegacyDate(isoDate) ? isoDate : null;
  }

  const isoDate = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(text)?.[1];
  return isoDate && isValidLegacyDate(isoDate) ? isoDate : null;
}

function excelDateSerial(value: string, columnName: string): number {
  const normalizedDate = dateForExcelSerial(value);
  if (!normalizedDate) {
    throw new Error(`A data da coluna "${columnName}" precisa estar no formato DD/MM/AAAA ou AAAA-MM-DD.`);
  }
  const [year, month, day] = normalizedDate.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000) + 25_569;
}

function legacyDate(value: unknown, rowNumber: number, columnName: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = dateOnlyText(value);
    if (date) return date;
  } else {
    const text = cellText(value).trim();
    if (!text) return '';
    const brazilianDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
    if (brazilianDate) {
      const date = `${brazilianDate[3]}-${brazilianDate[2].padStart(2, '0')}-${brazilianDate[1].padStart(2, '0')}`;
      if (isValidLegacyDate(date)) return date;
    } else {
      const isoDate = /^(\d{4}-\d{2}-\d{2})/.exec(text);
      if (isoDate && isValidLegacyDate(isoDate[1])) {
        return isoDate[1];
      }
      const parsed = new Date(text);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
    }
  }
  throw new Error(`A data da coluna "${columnName}" na linha ${rowNumber} da aba BD é inválida.`);
}

function legacyId(kind: string, parts: string[]): string {
  return `bd-${kind}-${encodeURIComponent(parts.join('\u001f'))}`;
}

function findLegacyHeaderRowIndex(rows: unknown[][]): number {
  return rows.findIndex((row) =>
    ['Pedido', 'Serial Equipamento', 'CCID'].every((name) =>
      row.some((value) => normalizeHeader(value) === normalizeHeader(name)),
    ),
  );
}

function parseLegacyWorkbookHistory(rows: unknown[][]): LegacyWorkbookHistory {
  const headerRowIndex = findLegacyHeaderRowIndex(rows);
  if (headerRowIndex < 0) {
    throw new Error('Não encontrei os cabeçalhos esperados na aba BD; não importei os dados.');
  }

  const headers = rows[headerRowIndex];
  const columns = {
    orderNumber: legacyHeaderIndex(headers, 'Pedido'),
    equipmentType: legacyHeaderIndex(headers, 'Tipo Equipamento'),
    serialNumber: legacyHeaderIndex(headers, 'Serial Equipamento'),
    ccid: legacyHeaderIndex(headers, 'CCID'),
    terminalColor: legacyHeaderIndex(headers, 'Cor Termo'),
    terminalSize: legacyHeaderIndex(headers, 'Tam termo'),
    terminalDiameter: legacyHeaderIndex(headers, 'Diâmetro'),
    terminalQuantity: legacyHeaderIndex(headers, 'Qtd. Termo'),
    batteryType: legacyHeaderIndex(headers, 'Bateria'),
    kraftBoxType: legacyHeaderIndex(headers, 'Tipo Cx Kraft'),
    kraftQuantity: legacyHeaderIndex(headers, 'Qtd Kraft'),
    box3dType: legacyHeaderIndex(headers, 'Tipo Cx 3D'),
    box3dQuantity: legacyHeaderIndex(headers, 'Qtd. 3D'),
    magnetType: legacyHeaderIndex(headers, 'Tipo Imã'),
    magnetQuantity: legacyHeaderIndex(headers, 'Qtd. Imã'),
    separationDate: legacyHeaderIndex(headers, 'Data de entrega à Produção'),
    responsible: legacyHeaderIndex(headers, 'Responsável'),
    swapDate: legacyHeaderIndex(headers, 'Data de Entrega'),
    replacementSerial: legacyHeaderIndex(headers, 'Devolução/Troca'),
    replacementCcid: legacyHeaderIndex(headers, 'Troca de CCID'),
    separationId: headers.findIndex((value) =>
      normalizeHeader(value) === normalizeHeader(LEGACY_SEPARATION_ID_HEADER),
    ),
  };

  const separationGroups = new Map<string, {
    id: string;
    orderNumber: string;
    separationDate: string;
    manual: boolean;
    equipment: SeparatedEquipment[];
  }>();
  const swaps: ProductionEquipmentSwap[] = [];

  for (let rowIndex = headerRowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const value = (columnIndex: number) => cellText(cellValue(row, columnIndex)).trim();
    const storedOrderNumber = value(columns.orderNumber);
    const storedSeparationId = columns.separationId >= 0 ? value(columns.separationId) : '';
    const manualWithoutOrder =
      !storedOrderNumber && storedSeparationId.startsWith(LEGACY_MANUAL_ID_PREFIX);
    const separationId = manualWithoutOrder
      ? storedSeparationId.slice(LEGACY_MANUAL_ID_PREFIX.length)
      : storedSeparationId;
    const orderNumber = storedOrderNumber;
    const serialNumber = value(columns.serialNumber);
    const ccid = value(columns.ccid);
    const replacementSerial = value(columns.replacementSerial);
    const replacementCcid = value(columns.replacementCcid);
    const responsible = value(columns.responsible);
    const equipmentType = value(columns.equipmentType);

    const hasSeparationData = [
      equipmentType,
      serialNumber,
      ccid,
      value(columns.terminalColor),
      value(columns.terminalSize),
      value(columns.terminalDiameter),
      value(columns.terminalQuantity),
      value(columns.batteryType),
      value(columns.kraftBoxType),
      value(columns.kraftQuantity),
      value(columns.box3dType),
      value(columns.box3dQuantity),
      value(columns.magnetType),
      value(columns.magnetQuantity),
      value(columns.separationDate),
      responsible,
    ].some(Boolean);

    if (!storedOrderNumber && !manualWithoutOrder) {
      if (hasSeparationData || replacementSerial || replacementCcid) {
        throw new Error(`A linha ${rowIndex + 1} da aba BD tem dados, mas não tem número do pedido.`);
      }
      continue;
    }

    if (hasSeparationData) {
      const separationDate = legacyDate(
        cellValue(row, columns.separationDate),
        rowIndex + 1,
        'Data de entrega à Produção',
      );
      const groupKey = separationId || `${storedOrderNumber}\u001f${separationDate}`;
      let group = separationGroups.get(groupKey);
      if (!group) {
        group = {
          id: separationId || legacyId('separation', [storedOrderNumber, separationDate]),
          orderNumber,
          separationDate,
          manual: manualWithoutOrder,
          equipment: [],
        };
        separationGroups.set(groupKey, group);
      }
      group.equipment.push({
        id: '',
        equipmentType,
        serialNumber,
        ccid,
        terminalColor: value(columns.terminalColor),
        terminalSize: value(columns.terminalSize),
        terminalDiameter: value(columns.terminalDiameter),
        terminalQuantity: value(columns.terminalQuantity),
        batteryType: value(columns.batteryType),
        kraftBoxType: value(columns.kraftBoxType),
        kraftQuantity: value(columns.kraftQuantity),
        box3dType: value(columns.box3dType),
        box3dQuantity: value(columns.box3dQuantity),
        magnetType: value(columns.magnetType),
        magnetQuantity: value(columns.magnetQuantity),
        productionDeliveryDate: separationDate,
        productionResponsible: responsible,
      });
    }

    if (replacementSerial || replacementCcid) {
      const swappedOn = legacyDate(
        cellValue(row, columns.swapDate),
        rowIndex + 1,
        'Data de Entrega',
      );
      if (!swappedOn) {
        throw new Error(`A troca na linha ${rowIndex + 1} da aba BD não tem data de entrega.`);
      }
      if (replacementSerial) {
        if (!serialNumber) {
          throw new Error(`A troca de equipamento na linha ${rowIndex + 1} da aba BD não tem serial antigo.`);
        }
        let previousSerial = serialNumber;
        splitLegacyValues(replacementSerial).forEach((newValue) => {
          swaps.push({
            id: legacyId('swap', [
              orderNumber,
              swappedOn,
              'serial',
              equipmentType,
              previousSerial,
              newValue,
              responsible,
            ]),
            orderNumber,
            clientName: '',
            equipmentType,
            component: 'serial',
            previousValue: previousSerial,
            newValue,
            responsible,
            swappedOn,
          });
          previousSerial = newValue;
        });
      }
      if (replacementCcid) {
        if (!ccid) {
          throw new Error(`A troca de CCID na linha ${rowIndex + 1} da aba BD não tem CCID antigo.`);
        }
        let previousCcid = ccid;
        splitLegacyValues(replacementCcid).forEach((newValue) => {
          swaps.push({
            id: legacyId('swap', [
              orderNumber,
              swappedOn,
              'ccid',
              equipmentType,
              previousCcid,
              newValue,
              responsible,
            ]),
            orderNumber,
            clientName: '',
            equipmentType,
            component: 'ccid',
            previousValue: previousCcid,
            newValue,
            responsible,
            swappedOn,
          });
          previousCcid = newValue;
        });
      }
    }
  }

  const separations = [...separationGroups.values()].map((group) => {
    const id = group.id;
    const equipment = group.equipment.map((item, index) => ({
      ...item,
      id: `${id}-unit-${index + 1}`,
    }));
    const responsible = equipment.find((item) => item.productionResponsible)?.productionResponsible ?? '';
    const record: ProductionSeparationRecord = {
      id,
      archiveId: group.id,
      orderNumber: group.orderNumber,
      clientName: '',
      manual: group.manual,
      orderDetails: {
        requestedQuantity: equipment.length,
        productType: '',
        operator: '',
        equipmentModel: '',
        modelVariation: '',
        colorVariation: '',
        businessType: '',
        deliveryType: '',
        requestDate: '',
        expectedDeliveryDate: '',
      },
      separatedBy: responsible,
      deliveryResponsible: responsible,
      separationDate: group.separationDate,
      equipment,
    };
    return {
      id,
      orderNumber: group.orderNumber,
      clientName: '',
      finalizedAt: group.separationDate ? `${group.separationDate}T12:00:00.000Z` : '',
      data: record,
    };
  });

  return { separations, swaps };
}

async function appendLegacySeparation(
  record: SharedProductionSeparation,
  separationId: string,
): Promise<void> {
  if (!record.equipment.length) {
    throw new Error('A separação não tem equipamentos para gravar na aba BD.');
  }
  const rows = await listWorkbookWorksheetValues(LEGACY_HISTORY_SHEET);
  const headerRowIndex = findLegacyHeaderRowIndex(rows);
  if (headerRowIndex < 0) {
    throw new Error('Não encontrei os cabeçalhos esperados na aba BD; não gravei a separação.');
  }

  let headers = [...(rows[headerRowIndex] ?? [])];
  const columns = {
    orderNumber: legacyHeaderIndex(headers, 'Pedido'),
    equipmentType: legacyHeaderIndex(headers, 'Tipo Equipamento'),
    serialNumber: legacyHeaderIndex(headers, 'Serial Equipamento'),
    ccid: legacyHeaderIndex(headers, 'CCID'),
    terminalColor: legacyHeaderIndex(headers, 'Cor Termo'),
    terminalSize: legacyHeaderIndex(headers, 'Tam termo'),
    terminalDiameter: legacyHeaderIndex(headers, 'Diâmetro'),
    terminalQuantity: legacyHeaderIndex(headers, 'Qtd. Termo'),
    batteryType: legacyHeaderIndex(headers, 'Bateria'),
    kraftBoxType: legacyHeaderIndex(headers, 'Tipo Cx Kraft'),
    kraftQuantity: legacyHeaderIndex(headers, 'Qtd Kraft'),
    box3dType: legacyHeaderIndex(headers, 'Tipo Cx 3D'),
    box3dQuantity: legacyHeaderIndex(headers, 'Qtd. 3D'),
    magnetType: legacyHeaderIndex(headers, 'Tipo Imã'),
    magnetQuantity: legacyHeaderIndex(headers, 'Qtd. Imã'),
    separationDate: legacyHeaderIndex(headers, 'Data de entrega à Produção'),
    responsible: legacyHeaderIndex(headers, 'Responsável'),
  };
  let idColumnIndex = headers.findIndex((value) =>
    normalizeHeader(value) === normalizeHeader(LEGACY_SEPARATION_ID_HEADER),
  );
  const updates: Array<{ address: string; values: unknown[][]; numberFormat?: string[][] }> = [];
  if (idColumnIndex < 0) {
    const lastUsedColumnIndex = rows.reduce<number>((lastColumn, row) =>
      row.reduce<number>((last, value, index) => cellText(value).trim() ? index : last, lastColumn),
    -1);
    const lastHeaderIndex = headers.reduce<number>((last, value, index) =>
      cellText(value).trim() ? index : last,
    -1);
    idColumnIndex = Math.max(lastUsedColumnIndex, lastHeaderIndex) + 1;
    updates.push({
      address: `${excelColumnName(idColumnIndex)}${headerRowIndex + 1}`,
      values: [[LEGACY_SEPARATION_ID_HEADER]],
    });
    headers[idColumnIndex] = LEGACY_SEPARATION_ID_HEADER;
  }

  const manualWithoutOrder = !record.orderNumber.trim();
  const worksheetSeparationId = manualWithoutOrder
    ? `${LEGACY_MANUAL_ID_PREFIX}${separationId}`
    : separationId;
  const existingIdRows = rows
    .map((row, index) =>
      cellText(cellValue(row, idColumnIndex)) === worksheetSeparationId ? index : -1,
    )
    .filter((index) => index > headerRowIndex);
  const orderNumber = record.orderNumber.trim();
  if (existingIdRows.some((rowIndex) =>
    normalizeHeader(cellValue(rows[rowIndex], columns.orderNumber)) !== '' &&
    normalizeHeader(cellValue(rows[rowIndex], columns.orderNumber)) !== normalizeHeader(orderNumber),
  )) {
    throw new LegacySeparationIdCollisionError();
  }
  let firstRowNumber = rows.length + 1;
  if (existingIdRows.length) {
    const contiguous = existingIdRows.every((rowIndex, index) =>
      rowIndex === existingIdRows[0] + index,
    );
    const isIncompleteAppendAtEnd =
      existingIdRows.length < record.equipment.length &&
      existingIdRows[existingIdRows.length - 1] === rows.length - 1;
    if (
      !contiguous ||
      existingIdRows.length > record.equipment.length ||
      (existingIdRows.length < record.equipment.length && !isIncompleteAppendAtEnd)
    ) {
      throw new Error('A aba BD já contém uma gravação parcial desta separação em posições inesperadas. Não acrescentei linhas duplicadas.');
    }
    firstRowNumber = existingIdRows[0] + 1;
  }

  const rowWidth = Math.max(headers.length, idColumnIndex + 1);
  const outputRows = record.equipment.map((item) => {
    const row: unknown[] = Array.from({ length: rowWidth }, () => '');
    row[columns.orderNumber] = orderNumber;
    row[columns.equipmentType] = item.equipmentType;
    row[columns.serialNumber] = item.serialNumber;
    row[columns.ccid] = item.ccid;
    row[columns.terminalColor] = item.terminalColor;
    row[columns.terminalSize] = item.terminalSize;
    row[columns.terminalDiameter] = item.terminalDiameter;
    row[columns.terminalQuantity] = item.terminalQuantity;
    row[columns.batteryType] = item.batteryType;
    row[columns.kraftBoxType] = item.kraftBoxType;
    row[columns.kraftQuantity] = item.kraftQuantity;
    row[columns.box3dType] = item.box3dType;
    row[columns.box3dQuantity] = item.box3dQuantity;
    row[columns.magnetType] = item.magnetType;
    row[columns.magnetQuantity] = item.magnetQuantity;
    row[columns.separationDate] = item.productionDeliveryDate || record.separationDate;
    row[columns.responsible] =
      item.productionResponsible || record.deliveryResponsible || record.separatedBy;
    row[idColumnIndex] = worksheetSeparationId;
    return row;
  });
  const lastRowNumber = firstRowNumber + outputRows.length - 1;
  updates.push({
    address: `${excelColumnName(idColumnIndex)}${firstRowNumber}:${excelColumnName(idColumnIndex)}${lastRowNumber}`,
    values: outputRows.map((row) => [row[idColumnIndex]]),
  });
  const dataColumns = [
    columns.orderNumber,
    columns.equipmentType,
    columns.serialNumber,
    columns.ccid,
    columns.terminalColor,
    columns.terminalSize,
    columns.terminalDiameter,
    columns.terminalQuantity,
    columns.batteryType,
    columns.kraftBoxType,
    columns.kraftQuantity,
    columns.box3dType,
    columns.box3dQuantity,
    columns.magnetType,
    columns.magnetQuantity,
    columns.separationDate,
    columns.responsible,
  ].filter((columnIndex) =>
    columnIndex !== idColumnIndex &&
    columnIndex !== columns.batteryType &&
    columnIndex !== columns.separationDate,
  )
    .sort((left, right) => left - right);
  let groupStart = 0;
  while (groupStart < dataColumns.length) {
    let groupEnd = groupStart + 1;
    while (
      groupEnd < dataColumns.length &&
      dataColumns[groupEnd] === dataColumns[groupEnd - 1] + 1
    ) {
      groupEnd += 1;
    }
    const group = dataColumns.slice(groupStart, groupEnd);
    const firstColumn = excelColumnName(group[0]);
    const lastColumn = excelColumnName(group[group.length - 1]);
    updates.push({
      address: `${firstColumn}${firstRowNumber}:${lastColumn}${lastRowNumber}`,
      values: outputRows.map((row) => group.map((columnIndex) => row[columnIndex])),
    });
    groupStart = groupEnd;
  }
  const batteryColumn = excelColumnName(columns.batteryType);
  updates.push({
    address: `${batteryColumn}${firstRowNumber}:${batteryColumn}${lastRowNumber}`,
    values: outputRows.map((row) => [cellText(row[columns.batteryType])]),
    numberFormat: outputRows.map(() => ['@']),
  });
  const separationDateColumn = excelColumnName(columns.separationDate);
  updates.push({
    address: `${separationDateColumn}${firstRowNumber}:${separationDateColumn}${lastRowNumber}`,
    values: outputRows.map((row) => [
      excelDateSerial(cellText(row[columns.separationDate]), 'Data de entrega à Produção'),
    ]),
    numberFormat: outputRows.map(() => ['dd/mm/yyyy']),
  });
  await writeWorkbookWorksheetRanges(LEGACY_HISTORY_SHEET, updates);
  legacyWorkbookHistoryVersion += 1;
  legacyWorkbookHistoryCache = null;
  legacyWorkbookHistoryRequest = null;
}

async function getLegacyWorkbookHistory(): Promise<LegacyWorkbookHistory> {
  if (
    legacyWorkbookHistoryCache &&
    Date.now() - legacyWorkbookHistoryCache.loadedAt < LEGACY_HISTORY_CACHE_MS
  ) {
    return legacyWorkbookHistoryCache.history;
  }
  if (!legacyWorkbookHistoryRequest) {
    const requestVersion = legacyWorkbookHistoryVersion;
    legacyWorkbookHistoryRequest = listWorkbookWorksheetValues(LEGACY_HISTORY_SHEET)
      .then(parseLegacyWorkbookHistory)
      .then((history) => {
        if (requestVersion === legacyWorkbookHistoryVersion) {
          legacyWorkbookHistoryCache = { loadedAt: Date.now(), history };
        }
        return history;
      })
      .finally(() => {
        if (requestVersion === legacyWorkbookHistoryVersion) {
          legacyWorkbookHistoryRequest = null;
        }
      });
  }
  return legacyWorkbookHistoryRequest;
}

export interface ProductionEquipmentSwapLookup {
  orderNumber: string;
  equipmentType: string;
}

interface LegacyEquipmentSwapTarget extends ProductionEquipmentSwapLookup {
  rowIndex: number;
  responsibleColumn: number;
  swapDateColumn: number;
  replacementColumn: number;
  replacementValues: string[];
}

function findLegacyEquipmentSwapTarget(
  rows: unknown[][],
  previousValue: string,
  component: NewProductionEquipmentSwap['component'],
): LegacyEquipmentSwapTarget {
  const headerRowIndex = findLegacyHeaderRowIndex(rows);
  if (headerRowIndex < 0) {
    throw new Error('Não encontrei os cabeçalhos esperados na aba BD; a troca não foi registrada.');
  }
  const headers = rows[headerRowIndex] ?? [];
  const columns = {
    orderNumber: legacyHeaderIndex(headers, 'Pedido'),
    equipmentType: legacyHeaderIndex(headers, 'Tipo Equipamento'),
    serialNumber: legacyHeaderIndex(headers, 'Serial Equipamento'),
    ccid: legacyHeaderIndex(headers, 'CCID'),
    responsible: legacyHeaderIndex(headers, 'Responsável'),
    swapDate: legacyHeaderIndex(headers, 'Data de Entrega'),
    replacementSerial: legacyHeaderIndex(headers, 'Devolução/Troca'),
    replacementCcid: legacyHeaderIndex(headers, 'Troca de CCID'),
  };
  const sourceColumn = component === 'serial' ? columns.serialNumber : columns.ccid;
  const replacementColumn = component === 'serial'
    ? columns.replacementSerial
    : columns.replacementCcid;
  const normalizedPrevious = previousValue.trim().toLocaleUpperCase('en-US');
  const matches = rows
    .map((row, rowIndex) => ({ row, rowIndex }))
    .filter(({ row, rowIndex }) =>
      rowIndex > headerRowIndex &&
      (
        cellText(cellValue(row, sourceColumn)).trim().toLocaleUpperCase('en-US') === normalizedPrevious ||
        splitLegacyValues(cellText(cellValue(row, replacementColumn)))
          .some((value) => value.toLocaleUpperCase('en-US') === normalizedPrevious)
      ),
    );
  if (!matches.length) {
    throw new Error(
      `Não encontrei o valor antigo "${previousValue}" na coluna ${component === 'serial' ? 'Serial Equipamento' : 'CCID'} da aba BD.`,
    );
  }
  if (matches.length > 1) {
    throw new Error('O valor antigo aparece em mais de uma linha da aba BD. A troca não foi gravada para evitar alterar o equipamento errado.');
  }

  const { row, rowIndex } = matches[0];
  const replacementValues = splitLegacyValues(cellText(cellValue(row, replacementColumn)));
  const sourceValue = cellText(cellValue(row, sourceColumn)).trim();
  const currentValue = replacementValues[replacementValues.length - 1] || sourceValue;
  if (currentValue.toLocaleUpperCase('en-US') !== normalizedPrevious) {
    throw new Error(
      `O valor "${previousValue}" já foi substituído. Informe o serial/CCID mais recente dessa linha da aba BD.`,
    );
  }

  const orderNumber = cellText(cellValue(row, columns.orderNumber)).trim();
  const equipmentType = cellText(cellValue(row, columns.equipmentType)).trim();
  if (!orderNumber || !equipmentType) {
    throw new Error('A linha encontrada na aba BD não contém número do pedido ou tipo de equipamento.');
  }
  return {
    orderNumber,
    equipmentType,
    rowIndex,
    responsibleColumn: columns.responsible,
    swapDateColumn: columns.swapDate,
    replacementColumn,
    replacementValues,
  };
}

export async function lookupProductionEquipmentForSwap(
  previousValue: string,
  component: NewProductionEquipmentSwap['component'],
): Promise<ProductionEquipmentSwapLookup | null> {
  if (!isSharePointWorkbookConfigured) return null;
  if (!previousValue.trim()) return null;
  const rows = await listWorkbookWorksheetValues(LEGACY_HISTORY_SHEET);
  const target = findLegacyEquipmentSwapTarget(rows, previousValue, component);
  return { orderNumber: target.orderNumber, equipmentType: target.equipmentType };
}

function parseJsonCell(value: unknown, errorMessage: string): unknown {
  if (typeof value !== 'string' || value.length > MAX_EXCEL_CELL_LENGTH) {
    throw new Error(errorMessage);
  }
  try {
    return expandCompactSeparation(JSON.parse(value) as unknown);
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

function expandCompactSeparation(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  const compact = value as Record<string, unknown>;
  if (compact.$format !== COMPACT_SEPARATION_FORMAT) return value;
  if (!Array.isArray(compact.equipment)) {
    throw new Error('O registro compacto de separação está inválido.');
  }

  const { $format: _format, equipment, ...metadata } = compact;
  return {
    ...metadata,
    equipment: equipment.map((row): Record<string, unknown> => {
      if (!Array.isArray(row) || row.length !== 17) {
        throw new Error('Uma unidade do registro compacto de separação está inválida.');
      }
      const [
        id,
        equipmentType,
        serialNumber,
        ccid,
        terminalColor,
        terminalSize,
        terminalDiameter,
        terminalQuantity,
        batteryType,
        kraftBoxType,
        kraftQuantity,
        box3dType,
        box3dQuantity,
        magnetType,
        magnetQuantity,
        productionDeliveryDate,
        productionResponsible,
      ] = row;
      return {
        id,
        equipmentType,
        serialNumber,
        ccid,
        terminalColor,
        terminalSize,
        terminalDiameter,
        terminalQuantity,
        batteryType,
        kraftBoxType,
        kraftQuantity,
        box3dType,
        box3dQuantity,
        magnetType,
        magnetQuantity,
        productionDeliveryDate,
        productionResponsible,
      };
    }),
  };
}

function serializeCompactSeparation(
  record: ProductionSeparationRecord | SharedProductionSeparation,
): string {
  const { equipment, ...metadata } = record;
  const compact = {
    $format: COMPACT_SEPARATION_FORMAT,
    ...metadata,
    equipment: equipment.map((item): CompactEquipmentRow => [
      item.id,
      item.equipmentType,
      item.serialNumber,
      item.ccid,
      item.terminalColor,
      item.terminalSize,
      item.terminalDiameter,
      item.terminalQuantity,
      item.batteryType,
      item.kraftBoxType,
      item.kraftQuantity,
      item.box3dType,
      item.box3dQuantity,
      item.magnetType,
      item.magnetQuantity,
      item.productionDeliveryDate,
      item.productionResponsible,
    ]),
  };
  return serializeJsonCell(compact);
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
    reason?: unknown;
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
    reason: typeof row.reason === 'string' ? row.reason : '',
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
    reason: cellText(cellValue(values, 9)),
  });
}

function serializeSeparation(record: SharedProductionSeparation): string {
  const { revision: _revision, updatedAt: _updatedAt, ...data } = record;
  return serializeCompactSeparation(data);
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
    serializeCompactSeparation(record),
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
  const [rows, legacyHistory] = await Promise.all([
    listWorkbookTableRows(separationWorkbookTables.history),
    getLegacyWorkbookHistory(),
  ]);
  const tableRecords = rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map(parseWorkbookHistoryRow)
  const recordsById = new Map(legacyHistory.separations.map((record) => [record.id, record]));
  tableRecords.forEach((record) => recordsById.set(record.id, record));
  return [...recordsById.values()].sort((left, right) => right.finalizedAt.localeCompare(left.finalizedAt));
}

export async function listProductionEquipmentSwaps(): Promise<ProductionEquipmentSwap[]> {
  if (!isSharePointWorkbookConfigured) {
    const rows = readLocalRows<ProductionEquipmentSwap[]>(LOCAL_SWAPS_KEY, []);
    return [...rows].sort((left, right) => right.swappedOn.localeCompare(left.swappedOn));
  }
  const [rows, legacyHistory] = await Promise.all([
    listWorkbookTableRows(separationWorkbookTables.swaps),
    getLegacyWorkbookHistory(),
  ]);
  const tableSwaps = rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map(parseWorkbookSwapRow)
  const tableTransitions = new Set(tableSwaps.map(swapTransitionKey));
  const swapsById = new Map(
    legacyHistory.swaps
      .filter((swap) => !tableTransitions.has(swapTransitionKey(swap)))
      .map((swap) => [swap.id, swap]),
  );
  tableSwaps.forEach((swap) => swapsById.set(swap.id, swap));
  return [...swapsById.values()].sort((left, right) => right.swappedOn.localeCompare(left.swappedOn));
}

function swapTransitionKey(swap: ProductionEquipmentSwap): string {
  return [
    swap.orderNumber,
    swap.equipmentType,
    swap.component,
    swap.previousValue,
    swap.newValue,
  ].map((value) => value.trim().toLocaleLowerCase('en-US')).join('\u001f');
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
    throw new Error('A sequência foi alterada na planilha compartilhada. Carregue a versão mais recente antes de arquivar.');
  }

  const historyRows = await listWorkbookTableRows(separationWorkbookTables.history);
  const existingHistoryEntry = historyRows
    .filter((row) => cellText(cellValue(row.values[0], 1)) === record.orderNumber)
    .map((row) => ({ row, history: parseWorkbookHistoryRow(row) }))
    .find(({ history }) =>
      history.data.id === record.id &&
      Number((history.data as SharedProductionSeparation).revision) === record.revision &&
      (history.data as SharedProductionSeparation).updatedAt === record.updatedAt
    );
  const existingHistory = existingHistoryEntry?.history;
  let historyId = existingHistory?.id ?? record.archiveId ??
    legacyId('archive', [record.id, String(record.revision), record.updatedAt]);

  let historyIdChanged = false;
  try {
    await appendLegacySeparation(record, historyId);
  } catch (error) {
    if (!(error instanceof LegacySeparationIdCollisionError)) throw error;
    historyId = legacyId('archive-recovered', [
      record.id,
      record.orderNumber,
      String(record.revision),
      record.updatedAt,
    ]);
    historyIdChanged = true;
    await appendLegacySeparation(record, historyId);
  }
  if (existingHistoryEntry && historyIdChanged) {
    await replaceWorkbookTableRow(
      separationWorkbookTables.history,
      existingHistoryEntry.row.index,
      workbookHistoryValues(record, historyId, existingHistoryEntry.history.finalizedAt),
    );
  } else if (!existingHistory) {
    await appendWorkbookTableRow(
      separationWorkbookTables.history,
      workbookHistoryValues(record, historyId, new Date().toISOString()),
    );
  }
  await clearWorkbookTableRow(separationWorkbookTables.current, activeRow.index);
  return historyId;
}

export async function createProductionSeparation(
  record: ProductionSeparationRecord,
): Promise<SharedProductionSeparation> {
  const updatedAt = new Date().toISOString();
  const recordWithArchiveId = {
    ...record,
    archiveId: record.archiveId ?? crypto.randomUUID(),
  };
  if (!isSharePointWorkbookConfigured) {
    const nextRow = {
      id: record.id,
      revision: 0,
      data: recordWithArchiveId,
      updated_at: updatedAt,
    };
    writeLocalRows(LOCAL_CURRENT_KEY, [nextRow]);
    return parseSharedRecord(nextRow);
  }

  const sharedRecord: SharedProductionSeparation = {
    ...recordWithArchiveId,
    revision: 0,
    updatedAt,
  };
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
      data: {
        ...record,
        archiveId: record.archiveId ??
          legacyId('archive', [record.id, String(record.revision), record.updatedAt]),
      },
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
    throw new Error('A sequência foi alterada na planilha compartilhada desde a última atualização. Carregue a versão mais recente antes de salvar.');
  }

  const saved: SharedProductionSeparation = {
    ...record,
    archiveId: record.archiveId ?? current.archiveId ??
      legacyId('archive', [current.id, String(current.revision), current.updatedAt]),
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
  return parseSharedRecord(expandCompactSeparation(value));
}

export async function createProductionEquipmentSwap(
  swap: NewProductionEquipmentSwap,
): Promise<ProductionEquipmentSwap> {
  const previousValue = swap.previousValue.trim();
  const newValue = swap.newValue.trim();
  if ((!isSharePointWorkbookConfigured && !swap.orderNumber.trim()) || !previousValue || !newValue) {
    throw new Error('Preencha o pedido, o valor antigo e o novo valor.');
  }
  if (previousValue === newValue) {
    throw new Error('O valor novo precisa ser diferente do valor antigo.');
  }

  if (!isSharePointWorkbookConfigured) {
    const normalized: ProductionEquipmentSwap = {
      id: crypto.randomUUID(),
      orderNumber: swap.orderNumber.trim(),
      clientName: swap.clientName?.trim() ?? '',
      equipmentType: swap.equipmentType.trim(),
      component: swap.component,
      previousValue,
      newValue,
      reason: swap.reason?.trim() ?? '',
      responsible: swap.responsible.trim(),
      swappedOn: swap.swappedOn,
    };
    const swaps = readLocalRows<ProductionEquipmentSwap[]>(LOCAL_SWAPS_KEY, []);
    writeLocalRows(LOCAL_SWAPS_KEY, [...swaps, normalized]);
    return normalized;
  }

  const rows = await listWorkbookWorksheetValues(LEGACY_HISTORY_SHEET);
  const target = findLegacyEquipmentSwapTarget(rows, previousValue, swap.component);
  const nextReplacementValues = [...target.replacementValues, newValue];
  if (target.replacementValues.some(
    (value) => value.toLocaleUpperCase('en-US') === newValue.toLocaleUpperCase('en-US'),
  )) {
    throw new Error('O valor novo já aparece no histórico de trocas dessa linha da aba BD.');
  }
  const responsible = swap.responsible.trim();
  const normalized: ProductionEquipmentSwap = {
    id: legacyId('swap', [
      target.orderNumber,
      swap.swappedOn,
      swap.component,
      target.equipmentType,
      previousValue,
      newValue,
      responsible,
    ]),
    orderNumber: target.orderNumber,
    clientName: swap.clientName?.trim() ?? '',
    equipmentType: target.equipmentType,
    component: swap.component,
    previousValue,
    newValue,
    reason: swap.reason?.trim() ?? '',
    responsible,
    swappedOn: swap.swappedOn,
  };
  const existingSwapRows = await listWorkbookTableRows(separationWorkbookTables.swaps);
  const alreadyRecorded = existingSwapRows.some(
    (row) => cellText(cellValue(row.values[0], 0)) === normalized.id,
  );
  if (!alreadyRecorded) {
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
      normalized.reason ?? '',
    ]);
  }

  const rowNumber = target.rowIndex + 1;
  const updates: Array<{ address: string; values: unknown[][]; numberFormat?: string[][] }> = [];
  if (responsible) {
    updates.push({
      address: `${excelColumnName(target.responsibleColumn)}${rowNumber}`,
      values: [[responsible]],
    });
  }
  updates.push(
    {
      address: `${excelColumnName(target.swapDateColumn)}${rowNumber}`,
      values: [[excelDateSerial(swap.swappedOn, 'Data de Entrega')]],
      numberFormat: [['dd/mm/yyyy']],
    },
    {
      address: `${excelColumnName(target.replacementColumn)}${rowNumber}`,
      values: [[nextReplacementValues.join(', ')]],
    },
  );
  await writeWorkbookWorksheetRanges(LEGACY_HISTORY_SHEET, updates);
  legacyWorkbookHistoryVersion += 1;
  legacyWorkbookHistoryCache = null;
  legacyWorkbookHistoryRequest = null;
  return normalized;
}

export async function listProductionEquipmentSupportDiagnoses(): Promise<ProductionEquipmentSupportDiagnosis[]> {
  if (!isSharePointWorkbookConfigured) {
    return readLocalRows<ProductionEquipmentSupportDiagnosis[]>(LOCAL_SUPPORT_KEY, []);
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.support);
  return rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map((row) => {
      const values = row.values[0];
      return {
        id: cellText(cellValue(values, 0)),
        swapId: cellText(cellValue(values, 1)),
        orderNumber: cellText(cellValue(values, 2)),
        equipmentNumber: cellText(cellValue(values, 3)),
        previousValue: cellText(cellValue(values, 4)),
        component: cellText(cellValue(values, 5)) === 'ccid' ? 'ccid' : 'serial',
        status: (['Pendente', 'Em análise', 'Aprovado', 'Reprovado'].includes(cellText(cellValue(values, 6)))
          ? cellText(cellValue(values, 6))
          : 'Pendente') as ProductionEquipmentSupportDiagnosis['status'],
        diagnosis: cellText(cellValue(values, 7)),
        diagnosedBy: cellText(cellValue(values, 8)),
        diagnosedOn: dateOnlyText(cellValue(values, 9)),
        updatedAt: cellText(cellValue(values, 10)),
      };
    });
}

export async function saveProductionEquipmentSupportDiagnosis(
  diagnosis: ProductionEquipmentSupportDiagnosis,
): Promise<ProductionEquipmentSupportDiagnosis> {
  if (!isSharePointWorkbookConfigured) {
    const diagnoses = readLocalRows<ProductionEquipmentSupportDiagnosis[]>(LOCAL_SUPPORT_KEY, []);
    const next = [diagnosis, ...diagnoses.filter((item) => item.swapId !== diagnosis.swapId)];
    writeLocalRows(LOCAL_SUPPORT_KEY, next);
    return diagnosis;
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.support);
  const existing = rows.find((row) => cellText(cellValue(row.values[0], 1)) === diagnosis.swapId);
  const values = [
    diagnosis.id,
    diagnosis.swapId,
    diagnosis.orderNumber,
    diagnosis.equipmentNumber,
    diagnosis.previousValue,
    diagnosis.component,
    diagnosis.status,
    diagnosis.diagnosis,
    diagnosis.diagnosedBy,
    diagnosis.diagnosedOn,
    diagnosis.updatedAt,
  ];
  if (existing) {
    await replaceWorkbookTableRow(separationWorkbookTables.support, existing.index, values);
  } else {
    await appendWorkbookTableRow(separationWorkbookTables.support, values);
  }
  return diagnosis;
}

export async function listProductionEquipmentSupportRequests(): Promise<ProductionEquipmentSupportRequest[]> {
  if (!isSharePointWorkbookConfigured) {
    return readLocalRows<ProductionEquipmentSupportRequest[]>(LOCAL_SUPPORT_REQUESTS_KEY, []);
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.supportRequests);
  return rows
    .filter((row) => cellText(cellValue(row.values[0], 0)) !== '')
    .map((row) => {
      const values = row.values[0];
      return {
        id: cellText(cellValue(values, 0)),
        serialNumber: cellText(cellValue(values, 1)),
        orderNumber: cellText(cellValue(values, 2)),
        equipmentType: cellText(cellValue(values, 3)),
        reason: cellText(cellValue(values, 4)),
        requestedBy: cellText(cellValue(values, 5)),
        requestedOn: cellText(cellValue(values, 6)),
      };
    });
}

export async function saveProductionEquipmentSupportRequest(
  request: ProductionEquipmentSupportRequest,
): Promise<ProductionEquipmentSupportRequest> {
  if (!isSharePointWorkbookConfigured) {
    const requests = readLocalRows<ProductionEquipmentSupportRequest[]>(LOCAL_SUPPORT_REQUESTS_KEY, []);
    writeLocalRows(LOCAL_SUPPORT_REQUESTS_KEY, [
      request,
      ...requests.filter((item) => item.id !== request.id),
    ]);
    return request;
  }
  const rows = await listWorkbookTableRows(separationWorkbookTables.supportRequests);
  const existing = rows.find((row) => cellText(cellValue(row.values[0], 0)) === request.id);
  const values = [
    request.id,
    request.serialNumber,
    request.orderNumber,
    request.equipmentType,
    request.reason,
    request.requestedBy,
    request.requestedOn,
  ];
  if (existing) {
    await replaceWorkbookTableRow(separationWorkbookTables.supportRequests, existing.index, values);
  } else {
    await appendWorkbookTableRow(separationWorkbookTables.supportRequests, values);
  }
  return request;
}
