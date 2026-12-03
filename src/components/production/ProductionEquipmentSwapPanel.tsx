import { useEffect, useState, type FormEvent } from 'react';
import { Copy, LoaderCircle, Repeat2 } from 'lucide-react';
import {
  createProductionEquipmentSwap,
  lookupProductionEquipmentForSwap,
} from '../../services/productionSeparationService';
import { isSharePointWorkbookConfigured } from '../../services/sharePointWorkbook';
import type { EquipmentSwapComponent } from '../../types/productionSeparation';
import { copyRowsToClipboard } from '../../utils/productionSeparationExcel';
import { ErrorToast } from '../notifications/ToastNotifications';

function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Não foi possível registrar a troca.';
}

function isSwapComponent(value: string): value is EquipmentSwapComponent {
  return value === 'serial' || value === 'ccid';
}

export function ProductionEquipmentSwapPanel() {
  const [manualOrderNumber, setManualOrderNumber] = useState('');
  const [manualEquipmentType, setManualEquipmentType] = useState('');
  const [component, setComponent] = useState<EquipmentSwapComponent>('serial');
  const [previousValue, setPreviousValue] = useState('');
  const [newValue, setNewValue] = useState('');
  const [reason, setReason] = useState('');
  const [equipmentLookup, setEquipmentLookup] = useState<{
    orderNumber: string;
    equipmentType: string;
  } | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [responsible, setResponsible] = useState('');
  const [swappedOn, setSwappedOn] = useState(localDate);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');
  const orderNumber = isSharePointWorkbookConfigured
    ? equipmentLookup?.orderNumber ?? ''
    : manualOrderNumber;
  const equipmentType = isSharePointWorkbookConfigured
    ? equipmentLookup?.equipmentType ?? ''
    : manualEquipmentType;

  useEffect(() => {
    let active = true;
    const value = previousValue.trim();
    setEquipmentLookup(null);
    setLookupError('');
    if (!isSharePointWorkbookConfigured || !value) {
      setLookupLoading(false);
      return () => { active = false; };
    }

    setLookupLoading(true);
    const timeout = window.setTimeout(() => {
      void lookupProductionEquipmentForSwap(value, component)
        .then((result) => {
          if (active) setEquipmentLookup(result);
        })
        .catch((error) => {
          console.error('Falha ao localizar o equipamento antigo na aba BD:', error);
          if (active) setLookupError(errorText(error));
        })
        .finally(() => {
          if (active) setLookupLoading(false);
        });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [component, previousValue]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSharePointWorkbookConfigured && (!equipmentLookup || lookupLoading)) {
      setErrorMessage(lookupError || 'Informe um valor antigo que exista na aba BD para localizar o pedido e o tipo de equipamento.');
      return;
    }
    setSaving(true);
    setErrorMessage('');
    setNotice('');
    try {
      await createProductionEquipmentSwap({
        orderNumber,
        equipmentType,
        component,
        previousValue,
        newValue,
        reason,
        responsible,
        swappedOn,
      });
      setNotice(`Troca de ${component === 'serial' ? 'serial' : 'chip/CCID'} registrada no histórico e na linha correspondente da aba BD.`);
      setManualOrderNumber('');
      setManualEquipmentType('');
      setPreviousValue('');
      setNewValue('');
      setReason('');
    } catch (error) {
      console.error('Falha ao registrar troca de equipamento:', error);
      setErrorMessage(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyToExcel() {
    if (!orderNumber.trim() || !equipmentType.trim() || !previousValue.trim() || !newValue.trim()) {
      setErrorMessage('Preencha ou localize o pedido e o tipo do equipamento, além dos valores antigo e novo, antes de copiar.');
      return;
    }
    setErrorMessage('');
    setNotice('');
    try {
      await copyRowsToClipboard(
        [
          'Nº do pedido',
          'Tipo de Equipamento',
          'Item trocado',
          'Valor antigo',
          'Valor novo',
          'Motivo da troca',
          'Responsável',
          'Data da troca',
        ],
        [[
          orderNumber.trim(),
          equipmentType.trim(),
          component === 'serial' ? 'Serial' : 'Chip / CCID',
          previousValue.trim(),
          newValue.trim(),
          reason.trim(),
          responsible.trim(),
          swappedOn,
        ]],
      );
      setNotice('Troca copiada. Cole-a (Ctrl+V) na próxima linha vazia da aba "Contingência - Trocas" da planilha compartilhada. Se ainda não existir, crie a aba; remova o cabeçalho repetido ao adicionar outras trocas. Ela só fica online depois de colar no Excel.');
    } catch (error) {
      console.error('Falha ao copiar a troca para o Excel:', error);
      setErrorMessage(errorText(error));
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <header className="flex items-start gap-3">
        <div className="rounded-lg bg-amber-50 p-2 text-amber-700"><Repeat2 className="h-5 w-5" /></div>
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Registrar troca manual</h2>
          <p className="text-sm text-slate-600">Informe o valor antigo para localizar automaticamente o pedido e o tipo do equipamento. A troca será registrada no histórico e na linha correspondente da aba BD.</p>
        </div>
      </header>

      {errorMessage && (
        <ErrorToast message={errorMessage} />
      )}
      {lookupError && <ErrorToast message={lookupError} />}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-sm font-medium text-slate-700">
          Nº do pedido
          <input
            required={!isSharePointWorkbookConfigured}
            readOnly={isSharePointWorkbookConfigured}
            value={orderNumber}
            onChange={(event) => setManualOrderNumber(event.target.value)}
            placeholder={isSharePointWorkbookConfigured ? 'Preencha o valor antigo' : ''}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal read-only:bg-slate-50"
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Tipo de Equipamento
          <input
            required={!isSharePointWorkbookConfigured}
            readOnly={isSharePointWorkbookConfigured}
            value={equipmentType}
            onChange={(event) => setManualEquipmentType(event.target.value)}
            placeholder={isSharePointWorkbookConfigured ? 'Preencha o valor antigo' : ''}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal read-only:bg-slate-50"
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Item da troca
          <select value={component} onChange={(event) => { if (isSwapComponent(event.target.value)) setComponent(event.target.value); }} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal">
            <option value="serial">Serial</option>
            <option value="ccid">Chip / CCID</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Valor antigo
          <input
            required
            value={previousValue}
            onChange={(event) => setPreviousValue(event.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm font-normal"
          />
          {isSharePointWorkbookConfigured && (
            <span className="mt-1 block text-xs font-normal text-slate-500">
              {lookupLoading
                ? 'Localizando na aba BD...'
                : lookupError || (equipmentLookup ? 'Pedido e tipo localizados na planilha.' : 'Informe o serial ou CCID antigo para localizar.')}
            </span>
          )}
        </label>
        <label className="text-sm font-medium text-slate-700">
          Valor novo
          <input required value={newValue} onChange={(event) => setNewValue(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm font-normal" />
        </label>
        <label className="text-sm font-medium text-slate-700 sm:col-span-2">
          Motivo da troca
          <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" placeholder="Informe por que o serial ou chip/CCID foi trocado." />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Responsável
          <input value={responsible} onChange={(event) => setResponsible(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Data da troca
          <input required type="date" value={swappedOn} onChange={(event) => setSwappedOn(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <button type="submit" disabled={saving || lookupLoading} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60">
            {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Repeat2 className="h-4 w-4" />}
            {saving ? 'Registrando...' : 'Registrar troca'}
          </button>
          <button type="button" disabled={saving} onClick={() => void handleCopyToExcel()} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
            <Copy className="h-4 w-4" />
            Copiar para Excel
          </button>
        </div>
      </form>

      <p className="text-xs text-slate-500">
        A troca é registrada como um novo evento e não altera as separações concluídas; assim, os valores anteriores continuam preservados.
      </p>
    </section>
  );
}
