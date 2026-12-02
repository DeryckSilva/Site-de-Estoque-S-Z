import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Archive, ClipboardList, Copy, FileSpreadsheet, LoaderCircle, LogIn, Search, Save } from 'lucide-react';
import {
  createProductionSeparation,
  finalizeProductionSeparation,
  listCompletedProductionSeparations,
  listProductionSeparations,
  saveProductionSeparation,
} from '../../services/productionSeparationService';
import {
  beginSharePointSignIn,
  GraphRequestError,
  getSharePointAccount,
  isSharePointWorkbookConfigured,
  restoreSharePointWorkbookSession,
} from '../../services/sharePointWorkbook';
import type {
  ProductionSeparationRecord,
  SeparatedEquipment,
  SharedProductionSeparation,
} from '../../types/productionSeparation';
import type { ProductionOrder } from '../../types/production';
import { readPanelProductionOrders } from '../../services/productionOrdersService';
import { loadOrderLedgerRows } from '../../services/googleSheetOrders';
import {
  generateManualProductionSeparationSequence,
  generateProductionSeparationSequence,
  type ProductionSeparationRow,
  type ProductionSeparationSequence,
} from '../../utils/productionSeparationGenerator';
import { copyRowsToClipboard } from '../../utils/productionSeparationExcel';
import { ProductionSeparationHistoryPanel } from './ProductionSeparationHistoryPanel';
import { ProductionEquipmentSwapPanel } from './ProductionEquipmentSwapPanel';
import { ProductionEquipmentSwapHistoryPanel } from './ProductionEquipmentSwapHistoryPanel';
import { ProductionEquipmentSupportPanel } from './ProductionEquipmentSupportPanel';

const CURRENT_SEQUENCE_ID = '00000000-0000-4000-8000-000000000001';
const MANUAL_MODE_VALUE = '__manual_separation__';
type SeparationSection = 'current' | 'history' | 'swap' | 'swapHistory' | 'supportN2';

const SECTIONS: Array<{ id: SeparationSection; label: string }> = [
  { id: 'current', label: 'Separação atual' },
  { id: 'history', label: 'Histórico' },
  { id: 'swap', label: 'Troca manual' },
  { id: 'swapHistory', label: 'Histórico de trocas' },
  { id: 'supportN2', label: 'Suporte N2' },
];

const COLUMNS: Array<{ key: keyof Omit<ProductionSeparationRow, 'id'>; label: string }> = [
  { key: 'orderNumber', label: 'Nº do pedido' },
  { key: 'equipmentType', label: 'Tipo de equipamento' },
  { key: 'serialNumber', label: 'Serial' },
  { key: 'ccid', label: 'CCID / chip' },
  { key: 'terminalColor', label: 'Cor termo' },
  { key: 'terminalSize', label: 'Tam. termo' },
  { key: 'terminalDiameter', label: 'Diâmetro' },
  { key: 'terminalQuantity', label: 'Qtd. termo' },
  { key: 'battery', label: 'Bateria' },
  { key: 'kraftBoxType', label: 'Tipo cx. Kraft' },
  { key: 'kraftQuantity', label: 'Qtd. Kraft' },
  { key: 'box3dType', label: 'Tipo cx. 3D' },
  { key: 'box3dQuantity', label: 'Qtd. 3D' },
  { key: 'magnetType', label: 'Tipo ímã' },
  { key: 'magnetQuantity', label: 'Qtd. ímã' },
  { key: 'deliveryDate', label: 'Data' },
  { key: 'responsible', label: 'Responsável' },
];

const REPEATED_COLUMNS = COLUMNS.filter(({ key }) => key !== 'serialNumber' && key !== 'ccid');

type DistinctFieldKey = 'serialNumber' | 'ccid';

function isDistinctFieldKey(key: keyof Omit<ProductionSeparationRow, 'id'>): key is DistinctFieldKey {
  return key === 'serialNumber' || key === 'ccid';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof GraphRequestError) {
    const graphCode = error.graphCode ?? 'não informado';
    const requestId = error.requestId ? `; request-id: ${error.requestId}` : '';
    return `Microsoft Graph falhou durante ${error.operation} (HTTP ${error.status}; código: ${graphCode}${requestId}). ${error.message}`;
  }
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error && 'message' in error && typeof error.message === 'string'
      ? error.message
      : typeof error === 'string' && error.trim()
        ? error
        : 'Não foi possível concluir a operação.';
  if (message.includes('interaction_in_progress')) {
    return 'Já existe um login Microsoft em andamento. Feche outras janelas de login e atualize a página para tentar novamente.';
  }
  return message;
}

function localDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function normalizeOrderNumber(value: string): string {
  return value.trim().toLocaleLowerCase('pt-BR');
}

function parseBatchLines(value: string): string[] {
  const lines = value.replace(/\r/g, '').split('\n').map((line) => line.trim());
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function parseTabSeparatedBatch(value: string): Array<{ serial: string; ccid: string }> {
  const lines = value.replace(/\r/g, '').split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.map((line) => {
    const columns = line.split('\t');
    return {
      serial: (columns[0] ?? '').trim(),
      ccid: (columns[1] ?? '').trim(),
    };
  });
}

function toRecord(sequence: ProductionSeparationSequence): ProductionSeparationRecord {
  const equipment: SeparatedEquipment[] = sequence.rows.map((row) => ({
    id: row.id,
    equipmentType: row.equipmentType,
    serialNumber: row.serialNumber,
    ccid: row.ccid,
    terminalColor: row.terminalColor,
    terminalSize: row.terminalSize,
    terminalDiameter: row.terminalDiameter,
    terminalQuantity: row.terminalQuantity,
    batteryType: row.battery,
    kraftBoxType: row.kraftBoxType,
    kraftQuantity: row.kraftQuantity,
    box3dType: row.box3dType,
    box3dQuantity: row.box3dQuantity,
    magnetType: row.magnetType,
    magnetQuantity: row.magnetQuantity,
    productionDeliveryDate: row.deliveryDate,
    productionResponsible: row.responsible,
  }));

  return {
    id: CURRENT_SEQUENCE_ID,
    archiveId: sequence.archiveId,
    orderNumber: sequence.orderNumber,
    clientName: sequence.clientName,
    manual: sequence.manual,
    orderDetails: {
      requestedQuantity: sequence.rows.length,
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
    separatedBy: '',
    deliveryResponsible: '',
    separationDate: localDate(),
    equipment,
  };
}

function fromRecord(record: ProductionSeparationRecord): ProductionSeparationSequence {
  return {
    archiveId: record.archiveId ?? crypto.randomUUID(),
    orderNumber: record.orderNumber,
    clientName: record.clientName,
    manual: record.manual,
    rows: record.equipment.map((item) => ({
      id: item.id,
      orderNumber: record.orderNumber,
      equipmentType: item.equipmentType,
      serialNumber: item.serialNumber,
      ccid: item.ccid,
      terminalColor: item.terminalColor,
      terminalSize: item.terminalSize,
      terminalDiameter: item.terminalDiameter,
      terminalQuantity: String(item.terminalQuantity),
      battery: item.batteryType,
      kraftBoxType: item.kraftBoxType,
      kraftQuantity: String(item.kraftQuantity),
      box3dType: item.box3dType,
      box3dQuantity: String(item.box3dQuantity),
      magnetType: item.magnetType,
      magnetQuantity: String(item.magnetQuantity),
      deliveryDate: item.productionDeliveryDate,
      responsible: item.productionResponsible,
    })),
  };
}

export function ProductionSeparationTab() {
  const [orderNumber, setOrderNumber] = useState('');
  const [separationMode, setSeparationMode] = useState<'order' | 'manual'>('order');
  const [manualQuantity, setManualQuantity] = useState(1);
  const [panelOrders, setPanelOrders] = useState<ProductionOrder[]>(readPanelProductionOrders);
  const [completedOrderNumbers, setCompletedOrderNumbers] = useState<Set<string>>(() => new Set());
  const [completedOrdersLoaded, setCompletedOrdersLoaded] = useState(false);
  const [sequence, setSequence] = useState<ProductionSeparationSequence | null>(null);
  const [sharedRecord, setSharedRecord] = useState<SharedProductionSeparation | null>(null);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadingCurrentSequence, setLoadingCurrentSequence] = useState(isSharePointWorkbookConfigured);
  const [isConnecting, setIsConnecting] = useState(false);
  const [signedInUser, setSignedInUser] = useState('');
  const [connectedUser, setConnectedUser] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [sequenceConflict, setSequenceConflict] = useState(false);
  const [serialBatch, setSerialBatch] = useState('');
  const [ccidBatch, setCcidBatch] = useState('');
  const [activeSection, setActiveSection] = useState<SeparationSection>('current');
  const [finalizing, setFinalizing] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');
  const isDirtyRef = useRef(false);
  const isSavingRef = useRef(false);
  const isConnectingRef = useRef(false);
  const sharedRecordRef = useRef<SharedProductionSeparation | null>(null);

  function markDirty(value: boolean) {
    isDirtyRef.current = value;
    setIsDirty(value);
  }

  async function refreshCurrentSequence() {
    const records = await listProductionSeparations();
    const incoming = records.find((record) => record.id === CURRENT_SEQUENCE_ID) || null;
    const previous = sharedRecordRef.current;
    if (isSavingRef.current) return;
    if (isDirtyRef.current) {
      const currentChanged = (previous === null) !== (incoming === null) ||
        Boolean(previous && incoming && (
          incoming.revision !== previous.revision || incoming.updatedAt !== previous.updatedAt
        ));
      if (currentChanged) {
        setSequenceConflict(true);
        setErrorMessage('A sequência foi alterada na planilha compartilhada enquanto você editava. Carregue a versão mais recente antes de salvar.');
      }
      return;
    }

    sharedRecordRef.current = incoming;
    setSharedRecord(incoming);
    setSequenceConflict(false);
    if (incoming) {
      setSequence(fromRecord(incoming));
      setOrderNumber(incoming.orderNumber);
      setSeparationMode(incoming.manual ? 'manual' : 'order');
      if (previous && incoming.updatedAt !== previous.updatedAt) {
        setNotice('Sequência atualizada por outra pessoa na planilha compartilhada.');
      }
    } else if (!isDirtyRef.current) {
      setSequence(null);
      setOrderNumber('');
      setSeparationMode('order');
    }
    setLoadingCurrentSequence(false);
  }

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      if (!isSharePointWorkbookConfigured) {
        setNotice('Modo local: os dados ficam apenas neste navegador. Configure o acesso ao Excel Online para compartilhar com a equipe.');
        try {
          await refreshCurrentSequence();
        } catch (error) {
          console.error('Falha ao carregar a sequência local:', error);
          if (active) setErrorMessage(getErrorMessage(error));
        } finally {
          if (active) setLoadingCurrentSequence(false);
        }
        return;
      }
      try {
        const account = await getSharePointAccount();
        if (!active) return;
        if (!account) {
          setNotice('Conecte-se com sua conta Microsoft para carregar e compartilhar as separações pela planilha.');
          setLoadingCurrentSequence(false);
          return;
        }
        setSignedInUser(account.name || account.username);
        const workbookAccount = await restoreSharePointWorkbookSession();
        if (!active) return;
        if (workbookAccount) setConnectedUser(workbookAccount.name || workbookAccount.username);
      } catch (error) {
        console.error('Falha ao inicializar o acesso ao Excel Online:', error);
        if (active) {
          setErrorMessage(getErrorMessage(error));
          setLoadingCurrentSequence(false);
        }
      }
    };
    void initialize();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const refreshOrders = () => setPanelOrders(readPanelProductionOrders());
    refreshOrders();
    const interval = window.setInterval(refreshOrders, 5_000);
    window.addEventListener('kiraso_orders_sync', refreshOrders);
    window.addEventListener('kiraso_mapping_state_sync', refreshOrders);
    window.addEventListener('storage', refreshOrders);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('kiraso_orders_sync', refreshOrders);
      window.removeEventListener('kiraso_mapping_state_sync', refreshOrders);
      window.removeEventListener('storage', refreshOrders);
    };
  }, []);

  useEffect(() => {
    if (isSharePointWorkbookConfigured && !connectedUser) return;
    let active = true;
    const refreshCompletedOrders = async () => {
      try {
        const history = await listCompletedProductionSeparations();
        if (!active) return;
        setCompletedOrderNumbers(new Set(
          history.map((record) => normalizeOrderNumber(record.orderNumber)).filter(Boolean),
        ));
        setCompletedOrdersLoaded(true);
      } catch (error) {
        console.error('Falha ao carregar os pedidos já arquivados:', error);
        if (active) {
          setCompletedOrdersLoaded(false);
          setErrorMessage(`Não foi possível verificar os pedidos já arquivados. ${getErrorMessage(error)}`);
        }
      }
    };
    void refreshCompletedOrders();
    const interval = window.setInterval(() => void refreshCompletedOrders(), 15_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [connectedUser]);

  useEffect(() => {
    sharedRecordRef.current = sharedRecord;
  }, [sharedRecord]);

  useEffect(() => {
    if (!isSharePointWorkbookConfigured || !connectedUser) return;
    let active = true;
    let refreshing = false;
    const refresh = () => {
      if (refreshing) return;
      refreshing = true;
      void refreshCurrentSequence().catch((error) => {
        console.error('Falha ao atualizar a sequência da planilha:', error);
        if (active) setErrorMessage(`Não foi possível atualizar a planilha. ${getErrorMessage(error)}`);
      }).finally(() => {
        refreshing = false;
      });
    };
    refresh();
    const interval = window.setInterval(refresh, 5_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [connectedUser]);

  async function handleConnect() {
    if (isConnectingRef.current) return;
    isConnectingRef.current = true;
    setIsConnecting(true);
    setErrorMessage('');
    try {
      const account = await getSharePointAccount();
      if (!account) {
        await beginSharePointSignIn();
        return;
      }

      const userName = account.name || account.username;
      setSignedInUser(userName);
      const workbookAccount = await restoreSharePointWorkbookSession();
      if (!workbookAccount) {
        throw new Error('A conta Microsoft está conectada, mas a planilha não foi localizada.');
      }
      const workbookUser = workbookAccount.name || workbookAccount.username;
      setConnectedUser(workbookUser);
      if (connectedUser === workbookUser) await refreshCurrentSequence();
    } catch (error) {
      console.error('Falha ao conectar a planilha do SharePoint:', error);
      if (error instanceof Error && error.message.includes('precisa ser renovada')) {
        try {
          await beginSharePointSignIn();
          return;
        } catch (signInError) {
          console.error('Falha ao renovar a sessão Microsoft:', signInError);
          setErrorMessage(`Não foi possível entrar novamente na Microsoft. ${getErrorMessage(signInError)}`);
        }
      } else {
        setErrorMessage(getErrorMessage(error));
      }
    } finally {
      isConnectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function persistSequence(candidate: ProductionSeparationSequence): Promise<SharedProductionSeparation | null> {
    setSaving(true);
    isSavingRef.current = true;
    setErrorMessage('');
    try {
      const record = toRecord(candidate);

      const existingRecord = sharedRecord && sharedRecord.id === CURRENT_SEQUENCE_ID
        ? sharedRecord
        : (await listProductionSeparations())
            .find((item) => item.id === CURRENT_SEQUENCE_ID) ?? null;

      const saved = existingRecord
        ? await saveProductionSeparation({
            ...record,
            id: existingRecord.id,
            revision: existingRecord.revision,
            updatedAt: existingRecord.updatedAt,
          })
        : await createProductionSeparation(record);

      setSharedRecord(saved);
      sharedRecordRef.current = saved;
      setSequence(fromRecord(saved));
      markDirty(false);
      setSequenceConflict(false);
      setNotice(isSharePointWorkbookConfigured
        ? 'Sequência salva na planilha do SharePoint e compartilhada com a equipe.'
        : 'Sequência salva localmente neste navegador; não está compartilhada com a equipe.');
      return saved;
    } catch (error) {
      console.error('Falha ao salvar a sequência compartilhada:', error);
      const message = getErrorMessage(error);
      if (message.includes('alterada na planilha compartilhada')) setSequenceConflict(true);
      setErrorMessage(`A sequência está visível nesta tela, mas não foi salva no compartilhamento. ${message}`);
      return null;
    } finally {
      isSavingRef.current = false;
      setSaving(false);
    }
  }

  async function handleCopySequenceToExcel() {
    if (!sequence) return;
    setErrorMessage('');
    setNotice('');
    const headers = [
      'Nº do pedido',
      'Cliente',
      'Unidade',
      'Tipo de equipamento',
      'Serial',
      'CCID / chip',
      'Cor termo',
      'Tam. termo',
      'Diâmetro',
      'Qtd. termo',
      'Bateria',
      'Tipo cx. Kraft',
      'Qtd. Kraft',
      'Tipo cx. 3D',
      'Qtd. 3D',
      'Tipo ímã',
      'Qtd. ímã',
      'Data',
      'Responsável',
    ];
    const rows = sequence.rows.map((row, index) => [
      sequence.orderNumber,
      sequence.clientName,
      index + 1,
      row.equipmentType,
      row.serialNumber,
      row.ccid,
      row.terminalColor,
      row.terminalSize,
      row.terminalDiameter,
      row.terminalQuantity,
      row.battery,
      row.kraftBoxType,
      row.kraftQuantity,
      row.box3dType,
      row.box3dQuantity,
      row.magnetType,
      row.magnetQuantity,
      row.deliveryDate,
      row.responsible,
    ]);
    try {
      await copyRowsToClipboard(headers, rows);
      setNotice('Dados copiados. Cole (Ctrl+V) na próxima linha vazia da aba "Contingência - Separações" da planilha compartilhada. Se ainda não existir, crie a aba; remova o cabeçalho repetido ao adicionar outros pedidos. Os dados só ficam online depois de colar no Excel.');
    } catch (error) {
      console.error('Falha ao copiar a sequência para o Excel:', error);
      setErrorMessage(getErrorMessage(error));
    }
  }

  async function handleFinalize() {
    if (!sequence) return;

    setFinalizing(true);
    setErrorMessage('');
    try {
      const current = isDirty || !sharedRecord
        ? await persistSequence(sequence)
        : sharedRecord;
      if (!current) return;
      await finalizeProductionSeparation(current);
      const completedOrderNumber = normalizeOrderNumber(sequence.orderNumber);
      if (completedOrderNumber) {
        setCompletedOrderNumbers((currentOrders) => new Set([...currentOrders, completedOrderNumber]));
      }
      setSequence(null);
      setSharedRecord(null);
      sharedRecordRef.current = null;
      setOrderNumber('');
      setSeparationMode('order');
      setSerialBatch('');
      setCcidBatch('');
      markDirty(false);
      setNotice(isSharePointWorkbookConfigured
        ? 'Sequência finalizada e arquivada na planilha do SharePoint.'
        : 'Sequência finalizada e arquivada neste navegador; não está compartilhada com a equipe.');
      setActiveSection('history');
    } catch (error) {
      console.error('Falha ao finalizar e arquivar a separação:', error);
      const message = getErrorMessage(error);
      if (message.includes('alterada na planilha compartilhada')) setSequenceConflict(true);
      setErrorMessage(`Não foi possível arquivar a separação. ${message}`);
    } finally {
      setFinalizing(false);
    }
  }

  async function handleReloadLatestSequence() {
    if (
      isDirtyRef.current &&
      !window.confirm('A tela tem alterações locais não salvas. Ao carregar a versão da planilha, essas alterações serão descartadas. Deseja continuar?')
    ) {
      return;
    }

    setSaving(true);
    isSavingRef.current = true;
    try {
      const records = await listProductionSeparations();
      const latest = records.find((record) => record.id === CURRENT_SEQUENCE_ID) || null;
      sharedRecordRef.current = latest;
      setSharedRecord(latest);
      setSequence(latest ? fromRecord(latest) : null);
      setOrderNumber(latest?.orderNumber ?? '');
      setSeparationMode(latest?.manual ? 'manual' : 'order');
      setSerialBatch('');
      setCcidBatch('');
      markDirty(false);
      setSequenceConflict(false);
      setErrorMessage('');
      setNotice(latest
        ? 'Versão mais recente carregada da planilha. Revise-a antes de continuar.'
        : 'A planilha não contém uma separação atual.');
    } catch (error) {
      console.error('Falha ao carregar a versão mais recente da separação:', error);
      setErrorMessage(`Não foi possível carregar a versão mais recente. ${getErrorMessage(error)}`);
    } finally {
      isSavingRef.current = false;
      setSaving(false);
    }
  }

  async function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setGenerating(true);
    setErrorMessage('');
    setNotice('');

    try {
      let generated: ProductionSeparationSequence;
      if (separationMode === 'manual') {
        generated = generateManualProductionSeparationSequence(manualQuantity);
      } else {
        if (!completedOrdersLoaded) {
          throw new Error('Aguarde o carregamento do histórico arquivado antes de selecionar um pedido.');
        }
        const selectedOrder = panelOrders.find((order) =>
          normalizeOrderNumber(order.pedido) === normalizeOrderNumber(orderNumber) &&
          order.status !== 'Concluído' &&
          Number(order.falta) > 0,
        );
        if (!selectedOrder || completedOrderNumbers.has(normalizeOrderNumber(orderNumber))) {
          throw new Error('Selecione um pedido pendente do Painel de pedidos para separar.');
        }
        const ledgerRows = await loadOrderLedgerRows();
        generated = generateProductionSeparationSequence(
          ledgerRows,
          selectedOrder.pedido,
          '',
          Number(selectedOrder.falta),
        );
      }
      setOrderNumber(generated.orderNumber);
      setSeparationMode(generated.manual ? 'manual' : 'order');
      setSequence(generated);
      markDirty(true);
      await persistSequence(generated);
    } catch (error) {
      console.error('Falha ao gerar a sequência de separação:', error);
      setErrorMessage(getErrorMessage(error));
    } finally {
      setGenerating(false);
    }
  }

  function updateRepeatedField(key: (typeof REPEATED_COLUMNS)[number]['key'], value: string) {
    if (key === 'orderNumber') setOrderNumber(value);
    setSequence((current) => {
      if (!current) return current;
      if (key === 'orderNumber') {
        return {
          ...current,
          orderNumber: value,
          rows: current.rows.map((row) => ({ ...row, orderNumber: value })),
        };
      }
      return {
        ...current,
        rows: current.rows.map((row) => ({ ...row, [key]: value })),
      };
    });
    markDirty(true);
  }

  const selectableOrders = panelOrders.filter((order, index, orders) => {
    const normalizedOrderNumber = normalizeOrderNumber(order.pedido);
    return Boolean(normalizedOrderNumber) &&
      order.status !== 'Concluído' &&
      Number(order.falta) > 0 &&
      !completedOrderNumbers.has(normalizedOrderNumber) &&
      orders.findIndex((candidate) => normalizeOrderNumber(candidate.pedido) === normalizedOrderNumber) === index;
  });
  const canGenerate = separationMode === 'manual'
    ? Number.isInteger(manualQuantity) && manualQuantity > 0
    : Boolean(orderNumber.trim()) && completedOrdersLoaded;

  function updateDistinctValue(rowId: string, key: DistinctFieldKey, value: string) {
    setSequence((current) => {
      if (!current) return current;
      return {
        ...current,
        rows: current.rows.map((row) => (row.id === rowId ? { ...row, [key]: value } : row)),
      };
    });
    markDirty(true);
  }

  function updateClientName(value: string) {
    setSequence((current) => current ? { ...current, clientName: value } : current);
    markDirty(true);
  }

  function applyBatchValues() {
    if (!sequence) return;
    setErrorMessage('');
    setNotice('');

    const tabSeparatedRows = !ccidBatch.trim() && serialBatch.includes('\t')
      ? parseTabSeparatedBatch(serialBatch)
      : null;
    const serials = tabSeparatedRows
      ? tabSeparatedRows.map((row) => row.serial)
      : parseBatchLines(serialBatch);
    const ccids = tabSeparatedRows
      ? tabSeparatedRows.map((row) => row.ccid)
      : parseBatchLines(ccidBatch);
    if (!serials.length && !ccids.length) {
      setErrorMessage('Cole pelo menos uma lista de seriais ou chips.');
      return;
    }
    if (serials.length > sequence.rows.length || ccids.length > sequence.rows.length) {
      setErrorMessage(`A sequência tem ${sequence.rows.length} unidades. Reduza a lista para não ultrapassar essa quantidade.`);
      return;
    }

    setSequence((current) => {
      if (!current) return current;
      return {
        ...current,
        rows: current.rows.map((row, index) => ({
          ...row,
          ...(index < serials.length ? { serialNumber: serials[index] } : {}),
          ...(index < ccids.length ? { ccid: ccids[index] } : {}),
        })),
      };
    });
    markDirty(true);
    const saveHint = isSharePointWorkbookConfigured
      ? 'Salve as alterações para compartilhar.'
      : 'No modo local, as alterações ficam apenas neste navegador.';
    setNotice(`Lote aplicado: ${serials.length} seriais e ${ccids.length} chips/CCIDs. ${saveHint}`);
    setSerialBatch('');
    setCcidBatch('');
  }

  return (
    <div className="space-y-5">
      <nav role="tablist" aria-label="Abas de separação" className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {SECTIONS.map((section) => (
          <button
            key={section.id}
            type="button"
            role="tab"
            aria-selected={activeSection === section.id}
            onClick={() => setActiveSection(section.id)}
            className={`rounded-md px-3 py-2 text-sm font-medium ${
              activeSection === section.id
                ? 'bg-blue-700 text-white'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {section.label}
          </button>
        ))}
      </nav>

      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 ${
        isSharePointWorkbookConfigured
          ? 'border-emerald-200 bg-emerald-50'
          : 'border-amber-200 bg-amber-50'
      }`}>
        <div className="flex items-start gap-2">
          <FileSpreadsheet className={`mt-0.5 h-5 w-5 shrink-0 ${
            isSharePointWorkbookConfigured ? 'text-emerald-700' : 'text-amber-700'
          }`} />
          <div className="text-sm">
            {isSharePointWorkbookConfigured ? (
              <>
                <p className="font-semibold text-slate-900">Base online: planilha do SharePoint</p>
                <p className="text-slate-600">
                  {connectedUser
                    ? `Conectado como ${connectedUser}. Atualização automática a cada 5 segundos.`
                    : signedInUser
                      ? `Conta Microsoft: ${signedInUser}. Acesso à planilha pendente.`
                      : 'Conecte-se com sua conta Microsoft para acessar a planilha.'}
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold text-slate-900">Excel Online ainda não configurado</p>
                <p className="text-slate-600">
                  Configure VITE_ENTRA_TENANT_ID, VITE_ENTRA_CLIENT_ID e VITE_SHAREPOINT_WORKBOOK_URL na publicação.
                  Até lá, os dados ficam somente neste navegador.
                </p>
              </>
            )}
          </div>
        </div>
        {isSharePointWorkbookConfigured && (
          <button
            type="button"
            disabled={isConnecting}
            onClick={() => void handleConnect()}
            className="inline-flex items-center gap-2 rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isConnecting ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
            {isConnecting
              ? 'Conectando...'
              : connectedUser
                ? 'Reconectar ao Excel Online'
                : signedInUser
                  ? 'Tentar conexão novamente'
                  : 'Conectar ao Excel Online'}
          </button>
        )}
      </div>

      <div className={activeSection === 'current' ? 'space-y-5' : 'hidden'}>
      <header className="flex items-start gap-3">
        <div className="rounded-lg bg-blue-50 p-2 text-blue-700">
          <ClipboardList className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-slate-900">Separação de pedidos</h1>
          <p className="mt-1 text-sm text-slate-600">
            Selecione um pedido pendente do Painel ou gere uma separação manual.
          </p>
        </div>
      </header>

      <form onSubmit={handleGenerate} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-end">
        <label className="block flex-1 text-sm font-medium text-slate-700">
          Pedido para separar
          <select
            value={separationMode === 'manual' ? MANUAL_MODE_VALUE : orderNumber}
            onChange={(event) => {
              const value = event.target.value;
              if (value === MANUAL_MODE_VALUE) {
                setSeparationMode('manual');
                setOrderNumber('');
              } else {
                setSeparationMode('order');
                setOrderNumber(value);
              }
            }}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          >
            <option value="">Selecione um pedido pendente</option>
            {completedOrdersLoaded && selectableOrders.map((order) => (
              <option key={order.id} value={order.pedido}>
                {order.pedido} — faltam {order.falta} equipamento(s)
              </option>
            ))}
            {sequence?.orderNumber && !sequence.manual &&
              !selectableOrders.some((order) => normalizeOrderNumber(order.pedido) === normalizeOrderNumber(sequence.orderNumber)) && (
                <option value={sequence.orderNumber}>{sequence.orderNumber} — sequência atual</option>
              )}
            <option value={MANUAL_MODE_VALUE}>Separação manual sem pedido</option>
          </select>
        </label>
        {separationMode === 'manual' && (
          <label className="block text-sm font-medium text-slate-700">
            Quantidade de equipamentos
            <input
              type="number"
              min="1"
              step="1"
              required
              value={manualQuantity}
              onChange={(event) => setManualQuantity(Number(event.target.value))}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            />
          </label>
        )}
        <button
          type="submit"
          disabled={generating || loadingCurrentSequence || !canGenerate}
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {generating || loadingCurrentSequence ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          {loadingCurrentSequence ? 'Carregando...' : generating ? 'Gerando...' : 'Gerar sequência'}
        </button>
      </form>

      {!completedOrdersLoaded && isSharePointWorkbookConfigured && (
        <p className="text-xs text-slate-500">
          Carregando o histórico arquivado para filtrar pedidos já finalizados. A separação manual continua disponível.
        </p>
      )}
      {completedOrdersLoaded && selectableOrders.length === 0 && (
        <p className="text-xs text-slate-500">Não há pedidos pendentes para separar no Painel.</p>
      )}
      {errorMessage && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
          {sequenceConflict && (
            <button
              type="button"
              disabled={saving || finalizing}
              onClick={() => void handleReloadLatestSequence()}
              className="ml-auto shrink-0 rounded border border-red-300 bg-white px-2 py-1 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-60"
            >
              Carregar versão da planilha
            </button>
          )}
        </div>
      )}
      {notice && <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{notice}</p>}

      {sequence ? (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div>
              <h2 className="font-semibold text-slate-900">
                {sequence.orderNumber
                  ? `Pedido ${sequence.orderNumber}`
                  : 'Separação manual sem pedido'}
              </h2>
              <label className="mt-1 flex items-center gap-1 text-sm text-slate-600">
                Cliente:
                <input
                  type="text"
                  value={sequence.clientName}
                  onChange={(event) => updateClientName(event.target.value)}
                  className="min-w-40 rounded border border-transparent bg-transparent px-1 py-0.5 outline-none focus:border-blue-400 focus:bg-white"
                />
              </label>
            </div>
            <div className="flex items-center gap-3">
              <span className="rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-800">
                {sequence.rows.length} {sequence.rows.length === 1 ? 'unidade' : 'unidades'}
              </span>
              <button
                type="button"
                disabled={saving || finalizing}
                onClick={() => void handleCopySequenceToExcel()}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Copy className="h-4 w-4" />
                Copiar para Excel
              </button>
              {isDirty && (
                <button
                  type="button"
                  disabled={saving || finalizing || sequenceConflict}
                  onClick={() => void persistSequence(sequence)}
                  className="inline-flex items-center gap-2 rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {saving ? 'Salvando...' : 'Salvar alterações'}
                </button>
              )}
              {sequence && (
                <button
                  type="button"
                  disabled={saving || finalizing || sequenceConflict}
                  onClick={() => void handleFinalize()}
                  className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {finalizing ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
                  {finalizing ? 'Arquivando...' : 'Finalizar e arquivar'}
                </button>
              )}
            </div>
          </div>

          <div className="border-b border-slate-200 p-4">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-slate-800">Campos repetidos em todas as unidades</h3>
              <p className="mt-1 text-xs text-slate-500">
                Edite cada valor uma vez aqui; a alteração é aplicada a todas as linhas. Serial e CCID são preenchidos por unidade.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {REPEATED_COLUMNS.map((column) => (
                <label key={column.key} className="block text-xs font-medium text-slate-600">
                  {column.key === 'orderNumber' && sequence.manual
                    ? 'Nº do pedido (opcional)'
                    : column.label}
                  <input
                    type="text"
                    value={sequence.rows[0]?.[column.key] ?? ''}
                    onChange={(event) => updateRepeatedField(column.key, event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="grid gap-3 border-b border-slate-200 bg-slate-50 p-4 lg:grid-cols-[1fr_1fr_auto] lg:items-end">
            <label className="block text-xs font-medium text-slate-700">
              Seriais — um por linha
              <textarea
                rows={4}
                value={serialBatch}
                onChange={(event) => setSerialBatch(event.target.value)}
                placeholder={'SERIAL001\nSERIAL002\nSERIAL003'}
                className="mt-1 w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Chips / CCID — um por linha
              <textarea
                rows={4}
                value={ccidBatch}
                onChange={(event) => setCcidBatch(event.target.value)}
                placeholder={'CCID001\nCCID002\nCCID003'}
                className="mt-1 w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            <button
              type="button"
              onClick={applyBatchValues}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-blue-200 bg-white px-4 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"
            >
              <ClipboardList className="h-4 w-4" />
              Aplicar em lote
            </button>
            <p className="text-xs text-slate-500 lg:col-span-3">
              Cole uma lista por área ou duas colunas tabuladas em Seriais. A linha 1 corresponde à unidade 1; linhas vazias limpam essa posição, linhas ausentes preservam os valores restantes e excedentes são recusadas.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-[2200px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-700">
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column.key} className="border-b border-slate-200 px-2 py-2 font-semibold">
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sequence.rows.map((row, rowIndex) => (
                  <tr key={row.id} className={rowIndex % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                    {COLUMNS.map((column) => {
                      const key = column.key;
                      return (
                        <td key={key} className="border-b border-slate-100 px-1.5 py-1">
                          {isDistinctFieldKey(key) ? (
                          <input
                            type="text"
                            aria-label={`${column.label}, linha ${rowIndex + 1}`}
                            value={row[key]}
                            onChange={(event) => updateDistinctValue(row.id, key, event.target.value)}
                            className="w-full min-w-24 rounded border border-transparent bg-transparent px-1.5 py-1 text-xs text-slate-800 outline-none focus:border-blue-400 focus:bg-white focus:ring-1 focus:ring-blue-100"
                          />
                        ) : (
                          <span className="block min-w-24 px-1.5 py-1 text-xs text-slate-800">
                            {row[key]}
                          </span>
                        )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500">
            Os valores repetidos são editados no painel acima. Serial e CCID podem ser ajustados por linha. Gerar uma nova sequência substitui a atual.
          </p>
        </section>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
          {loadingCurrentSequence ? 'Carregando a sequência compartilhada...' : 'A sequência do pedido aparecerá aqui após a geração.'}
        </div>
      )}
      </div>

      {activeSection === 'history' && <ProductionSeparationHistoryPanel />}
      {activeSection === 'swap' && <ProductionEquipmentSwapPanel />}
      {activeSection === 'swapHistory' && <ProductionEquipmentSwapHistoryPanel />}
      {activeSection === 'supportN2' && <ProductionEquipmentSupportPanel />}
    </div>
  );
}
