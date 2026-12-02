import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, LoaderCircle, Save, Wrench } from 'lucide-react';
import {
  listProductionEquipmentSupportDiagnoses,
  listProductionEquipmentSwaps,
  saveProductionEquipmentSupportDiagnosis,
} from '../../services/productionSeparationService';
import { isSharePointWorkbookConfigured } from '../../services/sharePointWorkbook';
import type {
  EquipmentSupportStatus,
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSwap,
} from '../../types/productionSeparation';

interface SupportEquipmentCandidate {
  id: string;
  serialNumber: string;
  orderNumber: string;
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

function supportCandidates(swaps: ProductionEquipmentSwap[]): SupportEquipmentCandidate[] {
  const candidates = new Map<string, SupportEquipmentCandidate>();
  swaps.forEach((swap) => {
    if (swap.component !== 'serial') return;

    const previousSerials = serialValues(swap.previousValue);
    const replacementSerials = serialValues(swap.newValue);
    const replacedSerials = [...previousSerials, ...replacementSerials.slice(0, -1)];
    replacedSerials.forEach((serialNumber) => {
      const key = normalizeSerial(serialNumber);
      if (!key || candidates.has(key)) return;
      candidates.set(key, {
        id: `serial:${key}`,
        serialNumber,
        orderNumber: swap.orderNumber,
        swappedOn: swap.swappedOn,
      });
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
  const [selectedSwapId, setSelectedSwapId] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<EquipmentSupportStatus>('Pendente');
  const [diagnosis, setDiagnosis] = useState('');
  const [diagnosedOn, setDiagnosedOn] = useState(localDate);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    let refreshing = false;
    const refresh = () => {
      if (refreshing) return;
      refreshing = true;
      void Promise.all([listProductionEquipmentSwaps(), listProductionEquipmentSupportDiagnoses()])
        .then(([swapResult, diagnosisResult]) => {
          if (active) {
            setSwaps(swapResult);
            setDiagnoses(diagnosisResult);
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
    return supportCandidates(swaps).filter((candidate) =>
      !diagnosed.has(normalizeSerial(candidate.serialNumber)) &&
      (!query || candidate.serialNumber.toLocaleLowerCase('pt-BR').includes(query) ||
        candidate.orderNumber.toLocaleLowerCase('pt-BR').includes(query)),
    );
  }, [swaps, diagnoses, search]);
  const selectedEquipment = pendingEquipment.find((candidate) => candidate.id === selectedSwapId);
  const visibleDiagnoses = diagnoses.filter((item) => item.component === 'serial');

  async function saveDiagnosis() {
    if (!selectedEquipment) {
      setErrorMessage('Selecione um equipamento antigo trocado.');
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
      const next = [
        record,
        ...diagnoses.filter((item) => item.swapId !== selectedEquipment.id),
      ];
      await saveProductionEquipmentSupportDiagnosis(record);
      setDiagnoses(next);
      setSelectedSwapId('');
      setDiagnosis('');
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
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{errorMessage}</span>
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.7fr)]">
        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">Seriais aguardando análise</h3>
              <p className="text-xs text-slate-500">{pendingEquipment.length} equipamento(s) disponíveis · chips/CCID não são exibidos</p>
            </div>
            <input aria-label="Buscar por serial ou pedido" placeholder="Buscar serial ou pedido" value={search} onChange={(event) => setSearch(event.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm sm:w-64" />
          </div>
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
            {loading ? (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">Carregando seriais do histórico...</p>
            ) : pendingEquipment.length ? pendingEquipment.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={selectedSwapId === candidate.id}
                onClick={() => setSelectedSwapId(candidate.id)}
                className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors ${
                  selectedSwapId === candidate.id
                    ? 'border-violet-500 bg-violet-50 ring-1 ring-violet-300'
                    : 'border-slate-200 bg-white hover:border-violet-300 hover:bg-slate-50'
                }`}
              >
                <span>
                  <span className="block font-mono text-lg font-bold tracking-wide text-slate-900">{candidate.serialNumber}</span>
                  <span className="mt-1 block text-xs text-slate-600">Serial antigo trocado · Pedido {candidate.orderNumber || '—'}</span>
                </span>
                <span className="text-xs text-slate-500">{candidate.swappedOn.split('-').reverse().join('/')}</span>
              </button>
            )) : (
              <p className="rounded-md bg-slate-50 p-4 text-sm text-slate-500">
                {search ? 'Nenhum serial corresponde à busca.' : 'Não há seriais pendentes para diagnóstico.'}
              </p>
            )}
          </div>
        </section>

        <section className="space-y-3 rounded-lg border border-slate-200 p-3">
          <h3 className="font-semibold text-slate-900">Registrar diagnóstico</h3>
          {selectedEquipment ? (
            <div className="rounded-md border border-violet-200 bg-violet-50 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-violet-700">Serial selecionado · valor antigo</p>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900">{selectedEquipment.serialNumber}</p>
              <p className="mt-1 text-xs text-slate-600">Pedido {selectedEquipment.orderNumber || '—'}</p>
            </div>
          ) : (
            <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-500">Selecione um serial na lista para iniciar a análise.</p>
          )}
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
        <table className="w-full min-w-[900px] border-collapse text-left text-sm">
          <thead className="bg-slate-100 text-xs font-semibold text-slate-700">
            <tr>
              <th className="px-3 py-2">Pedido</th>
              <th className="px-3 py-2">Nº do serial antigo</th>
              <th className="px-3 py-2">Situação</th>
              <th className="px-3 py-2">Diagnóstico</th>
              <th className="px-3 py-2">Responsável</th>
              <th className="px-3 py-2">Data</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-500">Carregando equipamentos trocados...</td></tr>
            ) : visibleDiagnoses.length ? visibleDiagnoses.map((item) => (
              <tr key={item.id} className="border-t border-slate-200">
                <td className="px-3 py-2 font-medium text-slate-900">{item.orderNumber}</td>
                <td className="px-3 py-2 font-mono">{item.previousValue}</td>
                <td className="px-3 py-2"><span className={`inline-flex rounded-full border px-2 py-1 text-xs font-semibold ${statusStyle(item.status)}`}>{item.status}</span></td>
                <td className="max-w-[360px] px-3 py-2 whitespace-pre-wrap">{item.diagnosis}</td>
                <td className="px-3 py-2">{item.diagnosedBy || '—'}</td>
                <td className="px-3 py-2">{item.diagnosedOn.split('-').reverse().join('/')}</td>
              </tr>
            )) : (
              <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-500">Nenhum diagnóstico registrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
