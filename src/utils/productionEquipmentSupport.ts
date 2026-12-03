import type {
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSupportRequest,
  ProductionEquipmentSwap,
} from '../types/productionSeparation';

export interface SupportEquipmentCandidate {
  id: string;
  serialNumber: string;
  orderNumber: string;
  equipmentType: string;
  reason: string;
  swappedOn: string;
}

export function serialValues(value: string): string[] {
  return value.split(',').map((serial) => serial.trim()).filter(Boolean);
}

export function normalizeSerial(value: string): string {
  return value.trim().toLocaleUpperCase('pt-BR');
}

export function supportCandidates(
  swaps: ProductionEquipmentSwap[],
  requests: ProductionEquipmentSupportRequest[],
): SupportEquipmentCandidate[] {
  const candidates = new Map<string, SupportEquipmentCandidate>();
  swaps.forEach((swap) => {
    if (swap.component !== 'serial') return;

    const previousSerials = serialValues(swap.previousValue);
    const replacementSerials = serialValues(swap.newValue);
    const replacedSerials = [...previousSerials, ...replacementSerials.slice(0, -1)];
    replacedSerials.forEach((serialNumber) => {
      const key = normalizeSerial(serialNumber);
      const id = `serial:${key}`;
      if (!key || candidates.has(id)) return;
      candidates.set(id, {
        id,
        serialNumber,
        orderNumber: swap.orderNumber,
        equipmentType: swap.equipmentType,
        reason: swap.reason ?? '',
        swappedOn: swap.swappedOn,
      });
    });
  });
  requests.forEach((request) => {
    const key = normalizeSerial(request.serialNumber);
    if (!key) return;
    const id = `serial:${key}`;
    const existing = candidates.get(id);
    candidates.set(id, {
      id,
      serialNumber: request.serialNumber,
      orderNumber: request.orderNumber || existing?.orderNumber || '',
      equipmentType: request.equipmentType || existing?.equipmentType || '',
      reason: request.reason || existing?.reason || '',
      swappedOn: existing?.swappedOn || request.requestedOn,
    });
  });
  return [...candidates.values()].sort((left, right) =>
    left.serialNumber.localeCompare(right.serialNumber, 'pt-BR'),
  );
}

export function diagnosedSerials(diagnoses: ProductionEquipmentSupportDiagnosis[]): Set<string> {
  const serials = new Set<string>();
  diagnoses.forEach((item) => {
    if (item.component !== 'serial') return;
    serialValues(item.previousValue || item.equipmentNumber).forEach((serial) => {
      serials.add(normalizeSerial(serial));
    });
  });
  return serials;
}
