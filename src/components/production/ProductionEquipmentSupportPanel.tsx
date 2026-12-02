import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, LoaderCircle, Save, Wrench } from 'lucide-react';
import {
  listProductionEquipmentSupportDiagnoses,
  listProductionEquipmentSwaps,
  saveProductionEquipmentSupportDiagnosis,
} from '../../services/productionSeparationService';
import type {
  EquipmentSupportStatus,
  ProductionEquipmentSupportDiagnosis,
  ProductionEquipmentSwap,
} from '../../types/productionSeparation';

function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function statusStyle(status: EquipmentSupportStatus): string {
  if (status === 'Aprovado') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'Reprovado') return 'border-red-200 bg-red-50 text-red-800';
  if (status === 'Em análise') return 'border-blue-200 bg-blue-50 text-blue-800';
  return 'border-amber-200 bg-amber-50 text-amber-800';
}

export function ProductionEquipmentSupportPanel() {
  const [swaps, setSwaps] = useState<ProductionEquipmentSwap[]>([]);
  const [diagnoses, setDiagnoses] = useState<ProductionEquipmentSupportDiagnosis[]>([]);
  const [selectedSwapId, setSelectedSwapId] = useState('');
  const [status, setStatus] = useState<EquipmentSupportStatus>('Pendente');
  const [diagnosis, setDiagnosis] = useState('');
  const [diagnosedBy, setDiagnosedBy] = useState('');
  const [diagnosedOn, setDiagnosedOn] = useState(localDate);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void Promise.all([
      listProductionEquipmentSwaps(),
      listProductionEquipmentSupportDiagnoses(),
    ])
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
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selectedSwapId) return;
    const existing = diagnoses.find((item) => item.swapId === selectedSwapId);
    setStatus(existing?.status ?? 'Pendente');
    setDiagnosis(existing?.diagnosis ?? '');
    setDiagnosedBy(existing?.diagnosedBy ?? '');
    setDiagnosedOn(existing?.diagnosedOn ?? localDate());
  }, [selectedSwapId, diagnoses]);

  const diagnosisBySwap = useMemo(
    () => new Map(diagnoses.map((item) => [item.swapId, item])),
    [diagnoses],
  );

  async function saveDiagnosis() {
    const swap = swaps.find((item) => item.id === selectedSwapId);
    if (!swap) {
      setErrorMessage('Selecione um equipamento antigo trocado.');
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
        id: diagnosisBySwap.get(swap.id)?.id ?? crypto.randomUUID(),
        swapId: swap.id,
        orderNumber: swap.orderNumber,
        equipmentNumber: swap.equipmentType || swap.previousValue,
        previousValue: swap.previousValue,
        component: swap.component,
        status,
        diagnosis: diagnosis.trim(),
        diagnosedBy: diagnosedBy.trim(),
        diagnosedOn,
        updatedAt: now,
      };
      const next = [
        record,
        ...diagnoses.filter((item) => item.swapId !== swap.id),
      ];
      await saveProductionEquipmentSupportDiagnosis(record);
      setDiagnoses(next);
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

      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <label className="text-sm font-medium text-slate-700">
          Equipamento antigo trocado
          <select value={selectedSwapId} onChange={(event) => setSelectedSwapId(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
            <option value="">Selecione...</option>
            {swaps.map((swap) => (
              <option key={swap.id} value={swap.id}>
                {swap.equipmentType || swap.previousValue} — Pedido {swap.orderNumber} — {swap.component === 'serial' ? 'Serial' : 'CCID'} antigo: {swap.previousValue}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Situação
          <select value={status} onChange={(event) => setStatus(event.target.value as EquipmentSupportStatus)} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
            <option>Pendente</option>
            <option>Em análise</option>
            <option>Aprovado</option>
            <option>Reprovado</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700 lg:col-span-2">
          Diagnóstico
          <textarea required rows={4} value={diagnosis} onChange={(event) => setDiagnosis(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" placeholder="Descreva o defeito encontrado, testes realizados e conclusão técnica." />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Técnico responsável
          <input value={diagnosedBy} onChange={(event) => setDiagnosedBy(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Data da análise
          <input type="date" value={diagnosedOn} onChange={(event) => setDiagnosedOn(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
      </div>

      <button type="button" disabled={saving || loading} onClick={saveDiagnosis} className="inline-flex items-center gap-2 rounded-md bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-60">
        {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        {saving ? 'Salvando...' : 'Salvar diagnóstico'}
      </button>

      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full min-w-[900px] border-collapse text-left text-sm">
          <thead className="bg-slate-100 text-xs font-semibold text-slate-700">
            <tr>
              <th className="px-3 py-2">Pedido</th>
              <th className="px-3 py-2">Nº do equipamento</th>
              <th className="px-3 py-2">Valor antigo</th>
              <th className="px-3 py-2">Situação</th>
              <th className="px-3 py-2">Diagnóstico</th>
              <th className="px-3 py-2">Responsável</th>
              <th className="px-3 py-2">Data</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">Carregando equipamentos trocados...</td></tr>
            ) : diagnoses.length ? diagnoses.map((item) => (
              <tr key={item.id} className="border-t border-slate-200">
                <td className="px-3 py-2 font-medium text-slate-900">{item.orderNumber}</td>
                <td className="px-3 py-2 font-mono">{item.equipmentNumber}</td>
                <td className="px-3 py-2 font-mono">{item.previousValue}</td>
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
