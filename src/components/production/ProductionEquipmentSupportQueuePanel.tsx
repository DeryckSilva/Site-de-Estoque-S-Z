import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { LoaderCircle, Save, Wrench } from 'lucide-react';
import {
  listProductionEquipmentSupportDiagnoses,
  listProductionEquipmentSupportRequests,
  listProductionEquipmentSwaps,
  saveProductionEquipmentSupportRequest,
} from '../../services/productionSeparationService';
import { isSharePointWorkbookConfigured } from '../../services/sharePointWorkbook';
import type {
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSupportRequest,
  ProductionEquipmentSwap,
} from '../../types/productionSeparation';
import {
  diagnosedSerials,
  normalizeSerial,
  supportCandidates,
} from '../../utils/productionEquipmentSupport';
import { ErrorToast } from '../notifications/ToastNotifications';

export function ProductionEquipmentSupportQueuePanel({ responsibleName }: { responsibleName: string }) {
  const [swaps, setSwaps] = useState<ProductionEquipmentSwap[]>([]);
  const [diagnoses, setDiagnoses] = useState<ProductionEquipmentSupportDiagnosis[]>([]);
  const [requests, setRequests] = useState<ProductionEquipmentSupportRequest[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const [manualSerial, setManualSerial] = useState('');
  const [manualOrderNumber, setManualOrderNumber] = useState('');
  const [manualEquipmentType, setManualEquipmentType] = useState('');
  const [manualReason, setManualReason] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [addingRequest, setAddingRequest] = useState(false);
  const [savingReason, setSavingReason] = useState(false);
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
          if (!active) return;
          setSwaps(swapResult);
          setDiagnoses(diagnosisResult);
          setRequests(requestResult);
        })
        .catch((error) => {
          if (active) setErrorMessage(error instanceof Error ? error.message : 'Não foi possível carregar a fila do Suporte N2.');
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
  const selectedEquipment = pendingEquipment.find((candidate) => candidate.id === selectedId);

  async function addManualEquipment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const serialNumber = manualSerial.trim();
    if (!serialNumber) {
      setErrorMessage('Informe o serial do equipamento.');
      return;
    }
    if (!responsibleName.trim()) {
      setErrorMessage('Não foi possível identificar seu login Microsoft. Conecte-se e tente novamente.');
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
      setSelectedId(request.id);
      setReason(request.reason);
      setManualSerial('');
      setManualOrderNumber('');
      setManualEquipmentType('');
      setManualReason('');
      setNotice('Equipamento salvo na fila do Suporte N2.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível adicionar o equipamento.');
    } finally {
      setAddingRequest(false);
    }
  }

  async function saveSelectedReason() {
    if (!selectedEquipment) {
      setErrorMessage('Selecione um equipamento para editar o motivo.');
      return;
    }
    if (!responsibleName.trim()) {
      setErrorMessage('Não foi possível identificar seu login Microsoft. Conecte-se e tente novamente.');
      return;
    }
    setSavingReason(true);
    setErrorMessage('');
    setNotice('');
    try {
      const currentRequest = requests.find((item) => item.id === selectedEquipment.id);
      const request: ProductionEquipmentSupportRequest = {
        id: selectedEquipment.id,
        serialNumber: selectedEquipment.serialNumber,
        orderNumber: selectedEquipment.orderNumber,
        equipmentType: selectedEquipment.equipmentType,
        reason: reason.trim(),
        requestedBy: currentRequest?.requestedBy || responsibleName.trim(),
        requestedOn: currentRequest?.requestedOn || new Date().toISOString(),
      };
      await saveProductionEquipmentSupportRequest(request);
      setRequests((current) => [request, ...current.filter((item) => item.id !== request.id)]);
      setNotice('Motivo salvo. Ele aparecerá para o Suporte N2 na fila.');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Não foi possível salvar o motivo.');
    } finally {
      setSavingReason(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <header className="flex items-start gap-3">
        <div className="rounded-lg bg-violet-50 p-2 text-violet-700"><Wrench className="h-5 w-5" /></div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Fila do Suporte N2 · Logística</h2>
          <p className="text-sm text-slate-600">Lance equipamentos para análise e edite/salve o motivo que será exibido ao Suporte N2.</p>
        </div>
      </header>

      {errorMessage && <ErrorToast message={errorMessage} />}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.7fr)]">
        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">Equipamentos aguardando análise</h3>
              <p className="text-xs text-slate-500">{pendingEquipment.length} equipamento(s) na fila · somente seriais</p>
            </div>
            <input aria-label="Buscar por serial ou pedido" placeholder="Buscar serial ou pedido" value={search} onChange={(event) => setSearch(event.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm sm:w-64" />
          </div>
          <form onSubmit={(event) => void addManualEquipment(event)} className="grid gap-2 rounded-lg border border-violet-100 bg-violet-50/50 p-3 sm:grid-cols-2">
            <p className="text-sm font-semibold text-slate-800 sm:col-span-2">Lançar serial sem troca para o Suporte N2</p>
            <input required value={manualSerial} onChange={(event) => setManualSerial(event.target.value)} placeholder="Serial do equipamento *" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-mono" />
            <input value={manualOrderNumber} onChange={(event) => setManualOrderNumber(event.target.value)} placeholder="Nº do pedido (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
            <input value={manualEquipmentType} onChange={(event) => setManualEquipmentType(event.target.value)} placeholder="Tipo de equipamento (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-2" />
            <textarea rows={2} value={manualReason} onChange={(event) => setManualReason(event.target.value)} placeholder="Motivo para enviar ao Suporte N2 (opcional)" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:col-span-2" />
            <button type="submit" disabled={addingRequest || loading} className="inline-flex items-center justify-center gap-2 rounded-md bg-violet-700 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60 sm:col-span-2 sm:justify-self-start">
              {addingRequest ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {addingRequest ? 'Salvando...' : 'Salvar e enviar para fila N2'}
            </button>
          </form>
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
            {loading ? (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">Carregando fila...</p>
            ) : pendingEquipment.length ? pendingEquipment.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={selectedId === candidate.id}
                onClick={() => {
                  setSelectedId(candidate.id);
                  setReason(candidate.reason);
                  setErrorMessage('');
                  setNotice('');
                }}
                className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors ${
                  selectedId === candidate.id
                    ? 'border-violet-500 bg-violet-50 ring-1 ring-violet-300'
                    : 'border-slate-200 bg-white hover:border-violet-300 hover:bg-slate-50'
                }`}
              >
                <span>
                  <span className="block font-mono text-lg font-bold tracking-wide text-slate-900">{candidate.serialNumber}</span>
                  <span className="mt-1 block text-xs text-slate-600">{candidate.equipmentType || 'Equipamento'} · Pedido {candidate.orderNumber || '—'}</span>
                  <span className="mt-1 block text-xs text-violet-800">Motivo: {candidate.reason || '—'}</span>
                </span>
                <span className="text-xs text-slate-500">{candidate.swappedOn.slice(0, 10).split('-').reverse().join('/')}</span>
              </button>
            )) : (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">
                {search ? 'Nenhum serial corresponde à busca.' : 'Não há equipamentos aguardando análise.'}
              </p>
            )}
          </div>
        </section>

        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <h3 className="font-semibold text-slate-900">Editar motivo da fila</h3>
          {selectedEquipment ? (
            <div className="rounded-md border border-violet-200 bg-violet-50 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-violet-700">Equipamento selecionado</p>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900">{selectedEquipment.serialNumber}</p>
              <p className="mt-1 text-xs text-slate-600">Pedido {selectedEquipment.orderNumber || '—'}</p>
            </div>
          ) : (
            <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-500">Selecione um equipamento para corrigir o motivo.</p>
          )}
          <label className="block text-sm font-medium text-slate-700">
            Motivo que será exibido ao Suporte N2
            <textarea rows={4} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" placeholder="Informe por que este equipamento foi encaminhado para análise." />
          </label>
          <button type="button" disabled={savingReason || loading || !selectedEquipment} onClick={() => void saveSelectedReason()} className="inline-flex items-center gap-2 rounded-md bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60">
            {savingReason ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {savingReason ? 'Salvando...' : 'Salvar motivo'}
          </button>
        </section>
      </div>
    </section>
  );
}
