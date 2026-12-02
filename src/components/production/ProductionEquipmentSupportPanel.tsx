import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { LoaderCircle, Save, Wrench } from 'lucide-react';
import {
  listProductionEquipmentSupportRequests,
  listProductionEquipmentSupportDiagnoses,
  listProductionEquipmentSwaps,
  saveProductionEquipmentSupportDiagnosis,
  saveProductionEquipmentSupportRequest,
} from '../../services/productionSeparationService';
import { isSharePointWorkbookConfigured } from '../../services/sharePointWorkbook';
import type {
  EquipmentSupportStatus,
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSupportRequest,
  ProductionEquipmentSwap,
} from '../../types/productionSeparation';
import { ErrorToast } from '../notifications/ToastNotifications';

interface SupportEquipmentCandidate {
  id: string;
  serialNumber: string;
  orderNumber: string;
  equipmentType: string;
  reason: string;
  swappedOn: string;
}

function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function serialValues(value: string): string[] {
  return value.split(',').map((serial) => serial.trim()).filter(Boolean);
}

function normalizeSerial(value: string): string {
  return value.trim().toLocaleUpperCase('pt-BR');
}

function supportCandidates(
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
        reason: '',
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
      reason: request.reason,
      swappedOn: existing?.swappedOn || request.requestedOn,
    });
  });
  return [...candidates.values()].sort((left, right) =>
    left.serialNumber.localeCompare(right.serialNumber, 'pt-BR'),
  );
}

function diagnosedSerials(diagnoses: ProductionEquipmentSupportDiagnosis[]): Set<string> {
  const serials = new Set<string>();
  diagnoses.forEach((item) => {
    if (item.component !== 'serial') return;
    serialValues(item.previousValue || item.equipmentNumber).forEach((serial) => {
      serials.add(normalizeSerial(serial));
    });
  });
  return serials;
}

function statusStyle(status: EquipmentSupportStatus): string {
  if (status === 'Aprovado') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'Reprovado') return 'border-red-200 bg-red-50 text-red-800';
  if (status === 'Em análise') return 'border-blue-200 bg-blue-50 text-blue-800';
  return 'border-amber-200 bg-amber-50 text-amber-800';
}

export function ProductionEquipmentSupportPanel({ responsibleName }: { responsibleName: string }) {
  const [swaps, setSwaps] = useState<ProductionEquipmentSwap[]>([]);
  const [diagnoses, setDiagnoses] = useState<ProductionEquipmentSupportDiagnosis[]>([]);
  const [requests, setRequests] = useState<ProductionEquipmentSupportRequest[]>([]);
  const [selectedSwapId, setSelectedSwapId] = useState('');
  const [search, setSearch] = useState('');
  const [manualSerial, setManualSerial] = useState('');
  const [manualOrderNumber, setManualOrderNumber] = useState('');
  const [manualEquipmentType, setManualEquipmentType] = useState('');
  const [manualReason, setManualReason] = useState('');
  const [status, setStatus] = useState<EquipmentSupportStatus>('Pendente');
  const [diagnosis, setDiagnosis] = useState('');
  const [reason, setReason] = useState('');
  const [diagnosedOn, setDiagnosedOn] = useState(localDate);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [addingRequest, setAddingRequest] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    let refreshing = false;
    const refresh = () => {
      if (refreshing) return;
      refreshing = true;
      void Promise.all([
        listProductionEquipmentSwaps(),
        listProductionEquipmentSupportDiagnoses(),
        listProductionEquipmentSupportRequests(),
      ])
        .then(([swapResult, diagnosisResult, requestResult]) => {
          if (active) {
            setSwaps(swapResult);
            setDiagnoses(diagnosisResult);
            setRequests(requestResult);
          }
        })
        .catch((error) => {
          if (active) setErrorMessage(error instanceof Error ? error.message : 'Não foi possível carregar os equipamentos trocados.');
        })
        .finally(() => {
          refreshing = false;
          if (active) setLoading(false);
        });
    };
    refresh();
    const interval = isSharePointWorkbookConfigured ? window.setInterval(refresh, 15_000) : undefined;
    return () => {
      active = false;
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    if (!selectedSwapId) return;
    setStatus('Pendente');
    setDiagnosis('');
    setDiagnosedOn(localDate());
    setErrorMessage('');
    setNotice('');
  }, [selectedSwapId]);

  const pendingEquipment = useMemo(() => {
    const diagnosed = diagnosedSerials(diagnoses);
    const query = search.trim().toLocaleLowerCase('pt-BR');
    return supportCandidates(swaps, requests).filter((candidate) =>
      !diagnosed.has(normalizeSerial(candidate.serialNumber)) &&
      (!query || candidate.serialNumber.toLocaleLowerCase('pt-BR').includes(query) ||
        candidate.orderNumber.toLocaleLowerCase('pt-BR').includes(query) ||
        candidate.equipmentType.toLocaleLowerCase('pt-BR').includes(query)),
    );
  }, [swaps, requests, diagnoses, search]);
  const selectedEquipment = pendingEquipment.find((candidate) => candidate.id === selectedSwapId);
  const visibleDiagnoses = diagnoses.filter((item) => item.component === 'serial');

  async function addManualEquipment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const serialNumber = manualSerial.trim();
    if (!serialNumber) {
      setErrorMessage('Informe o serial do equipamento.');
      return;
    }
    if (!responsibleName.trim()) {
      setErrorMessage('Não foi possível identificar o técnico pelo login. Conecte-se com sua conta Microsoft e tente novamente.');
      return;
    }
    const key = normalizeSerial(serialNumber);
    if (diagnosedSerials(diagnoses).has(key)) {
      setErrorMessage('Esse serial já possui um diagnóstico registrado no Suporte N2.');
      return;
    }
    if (pendingEquipment.some((candidate) => normalizeSerial(candidate.serialNumber) === key)) {
      setErrorMessage('Esse serial já está na fila do Suporte N2.');
      return;
    }

    setAddingRequest(true);
    setErrorMessage('');
    setNotice('');
    try {
      const request: ProductionEquipmentSupportRequest = {
        id: `serial:${key}`,
        serialNumber,
        orderNumber: manualOrderNumber.trim(),
        equipmentType: manualEquipmentType.trim(),
        reason: manualReason.trim(),
        requestedBy: responsibleName.trim(),
        requestedOn: new Date().toISOString(),
      };
      await saveProductionEquipmentSupportRequest(request);
      setRequests((current) => [request, ...current.filter((item) => item.id !== request.id)]);
      setSelectedSwapId(request.id);
      setReason(request.reason);
      setManualSerial('');
      setManualOrderNumber('');
      setManualEquipmentType('');
      setManualReason('');
      setNotice('Equipamento adicionado à fila do Suporte N2.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível adicionar o equipamento.');
    } finally {
      setAddingRequest(false);
    }
  }

  async function saveDiagnosis() {
    if (!selectedEquipment) {
      setErrorMessage('Selecione um equipamento para análise.');
      return;
    }
    if (!responsibleName.trim()) {
      setErrorMessage('Não foi possível identificar o técnico pelo login. Conecte-se com sua conta Microsoft e tente novamente.');
      return;
    }
    if (!diagnosis.trim()) {
      setErrorMessage('Informe o diagnóstico do equipamento.');
      return;
    }
    setSaving(true);
    setErrorMessage('');
    setNotice('');
    try {
      const now = new Date().toISOString();
      const record: ProductionEquipmentSupportDiagnosis = {
        id: crypto.randomUUID(),
        swapId: selectedEquipment.id,
        orderNumber: selectedEquipment.orderNumber,
        equipmentNumber: selectedEquipment.serialNumber,
        previousValue: selectedEquipment.serialNumber,
        component: 'serial',
        status,
        diagnosis: diagnosis.trim(),
        diagnosedBy: responsibleName.trim(),
        diagnosedOn,
        updatedAt: now,
      };
      const request: ProductionEquipmentSupportRequest = {
        id: selectedEquipment.id,
        serialNumber: selectedEquipment.serialNumber,
        orderNumber: selectedEquipment.orderNumber,
        equipmentType: selectedEquipment.equipmentType,
        reason: reason.trim(),
        requestedBy: responsibleName.trim(),
        requestedOn: requests.find((item) => item.id === selectedEquipment.id)?.requestedOn || now,
      };
      const next = [
        record,
        ...diagnoses.filter((item) => item.swapId !== selectedEquipment.id),
      ];
      await saveProductionEquipmentSupportRequest(request);
      await saveProductionEquipmentSupportDiagnosis(record);
      setRequests((current) => [request, ...current.filter((item) => item.id !== request.id)]);
      setDiagnoses(next);
      setSelectedSwapId('');
      setDiagnosis('');
      setReason('');
      setNotice('Diagnóstico do Suporte N2 registrado.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível registrar o diagnóstico.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <header className="flex items-start gap-3">
        <div className="rounded-lg bg-violet-50 p-2 text-violet-700"><Wrench className="h-5 w-5" /></div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Suporte N2</h2>
          <p className="text-sm text-slate-600">Analise equipamentos antigos substituídos e registre o diagnóstico técnico.</p>
        </div>
      </header>

      {errorMessage && (
        <ErrorToast message={errorMessage} />
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.7fr)]">
        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">Equipamentos aguardando análise</h3>
              <p className="text-xs text-slate-500">{pendingEquipment.length} equipamento(s) disponíveis · fila por serial, sem chips/CCID</p>
            </div>
            <input aria-label="Buscar por serial ou pedido" placeholder="Buscar serial ou pedido" value={search} onChange={(event) => setSearch(event.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm sm:w-64" />
          </div>
          <form onSubmit={(event) => void addManualEquipment(event)} className="grid gap-2 rounded-lg border border-violet-100 bg-violet-50/50 p-3 sm:grid-cols-2">
            <p className="text-sm font-semibold text-slate-800 sm:col-span-2">Adicionar equipamento manualmente</p>
            <input required value={manualSerial} onChange={(event) => setManualSerial(event.target.value)} placeholder="Serial do equipamento *" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-mono" />
            <input value={manualOrderNumber} onChange={(event) => setManualOrderNumber(event.target.value)} placeholder="Nº do pedido (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
            <input value={manualEquipmentType} onChange={(event) => setManualEquipmentType(event.target.value)} placeholder="Tipo de equipamento (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-2" />
            <input value={manualReason} onChange={(event) => setManualReason(event.target.value)} placeholder="Motivo para enviar ao Suporte N2 (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-2" />
            <button type="submit" disabled={addingRequest || loading} className="inline-flex items-center justify-center gap-2 rounded-md bg-violet-700 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60 sm:col-span-2 sm:justify-self-start">
              {addingRequest ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {addingRequest ? 'Adicionando...' : 'Adicionar à fila N2'}
            </button>
          </form>
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
            {loading ? (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">Carregando equipamentos...</p>
            ) : pendingEquipment.length ? pendingEquipment.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={selectedSwapId === candidate.id}
                onClick={() => {
                  setSelectedSwapId(candidate.id);
                  setReason(candidate.reason);
                }}
                className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors ${
                  selectedSwapId === candidate.id
                    ? 'border-violet-500 bg-violet-50 ring-1 ring-violet-300'
                    : 'border-slate-200 bg-white hover:border-violet-300 hover:bg-slate-50'
                }`}
              >
                <span>
                  <span className="block font-mono text-lg font-bold tracking-wide text-slate-900">{candidate.serialNumber}</span>
                  <span className="mt-1 block text-xs text-slate-600">{candidate.equipmentType || 'Equipamento'} · Pedido {candidate.orderNumber || '—'}</span>
                  {candidate.reason && <span className="mt-1 block text-xs text-violet-800">Motivo: {candidate.reason}</span>}
                </span>
                <span className="text-xs text-slate-500">{candidate.swappedOn.slice(0, 10).split('-').reverse().join('/')}</span>
              </button>
            )) : (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">
                {search ? 'Nenhum serial corresponde à busca.' : 'Não há equipamentos pendentes para diagnóstico.'}
              </p>
            )}
          </div>
        </section>

        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <h3 className="font-semibold text-slate-900">Registrar diagnóstico</h3>
          {selectedEquipment ? (
            <div className="rounded-md border border-violet-200 bg-violet-50 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-violet-700">Equipamento selecionado</p>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900">{selectedEquipment.serialNumber}</p>
              <p className="mt-1 text-xs text-slate-600">Pedido {selectedEquipment.orderNumber || '—'}</p>
            </div>
          ) : (
            <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-500">Selecione um equipamento na lista para iniciar a análise.</p>
          )}
          <label className="block text-sm font-medium text-slate-700">
            Motivo da troca ou do envio ao Suporte N2 (opcional)
            <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" placeholder="Ex.: equipamento sem comunicação, falha intermitente, devolução do cliente..." />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Situação
            <select value={status} onChange={(event) => setStatus(event.target.value as EquipmentSupportStatus)} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
              <option>Pendente</option>
              <option>Em análise</option>
              <option>Aprovado</option>
              <option>Reprovado</option>
            </select>
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Diagnóstico
            <textarea required rows={4} value={diagnosis} onChange={(event) => setDiagnosis(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" placeholder="Descreva o defeito encontrado, testes realizados e conclusão técnica." />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Técnico responsável (login)
            <input readOnly value={responsibleName} placeholder="Login não identificado" className="mt-1 w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-normal" />
          </label>
          {!responsibleName.trim() && <p className="text-xs text-amber-800">Conecte-se com sua conta Microsoft para registrar o técnico responsável automaticamente.</p>}
          <label className="block text-sm font-medium text-slate-700">
            Data da análise
            <input type="date" value={diagnosedOn} onChange={(event) => setDiagnosedOn(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" />
          </label>
          <button type="button" disabled={saving || loading || !selectedEquipment || !responsibleName.trim()} onClick={() => void saveDiagnosis()} className="inline-flex items-center gap-2 rounded-md bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60">
            {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saving ? 'Salvando...' : 'Salvar diagnóstico'}
          </button>
        </section>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
          <thead className="bg-slate-100 text-xs font-semibold text-slate-700">
            <tr>
              <th className="px-3 py-2">Pedido</th>
              <th className="px-3 py-2">Nº do equipamento</th>
              <th className="px-3 py-2">Motivo (opcional)</th>
              <th className="px-3 py-2">Situação</th>
              <th className="px-3 py-2">Diagnóstico</th>
              <th className="px-3 py-2">Responsável</th>
              <th className="px-3 py-2">Data</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">Carregando equipamentos...</td></tr>
            ) : visibleDiagnoses.length ? visibleDiagnoses.map((item) => (
              <tr key={item.id} className="border-t border-slate-200">
                <td className="px-3 py-2 font-medium text-slate-900">{item.orderNumber}</td>
                <td className="px-3 py-2 font-mono">{item.previousValue}</td>
                <td className="max-w-[260px] px-3 py-2 whitespace-pre-wrap">{requests.find((request) => request.id === item.swapId)?.reason || '—'}</td>
                <td className="px-3 py-2"><span className={`inline-flex rounded-full border px-2 py-1 text-xs font-semibold ${statusStyle(item.status)}`}>{item.status}</span></td>
                <td className="max-w-[360px] px-3 py-2 whitespace-pre-wrap">{item.diagnosis}</td>
                <td className="px-3 py-2">{item.diagnosedBy || '—'}</td>
                <td className="px-3 py-2">{item.diagnosedOn.split('-').reverse().join('/')}</td>
              </tr>
            )) : (
              <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">Nenhum diagnóstico registrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
