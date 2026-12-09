import React, { useMemo, useState } from 'react';
import {
  getDefaultParamsForProcessor,
  getProcessorDescriptor,
  getRegisteredUniversalCatalog,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { MachineCapabilityProfile, RecordingMode } from '../../machines/Machine';
import { ChannelMixerState } from '../../session/Session';
import {
  validateRoutingConnection,
  wouldCreateRoutingCycle,
} from '../../routing/RoutingGraphValidator';
import {
  buildRoutingNodesForMachine,
  canBusAssignToRecordTrack,
} from '../../routing/UniversalRoutingEngine';
import {
  BusCategory,
  ChannelConversionMode,
  ProcessorRackSlotConfig,
  RoutingConnection,
  RoutingConnectionType,
  SignalChannelFormat,
  UniversalBusConfig,
  UniversalReturnChannelConfig,
  UniversalRoutingGraphConfig,
} from '../../routing/UniversalRoutingTypes';

interface UniversalRoutingDialogProps {
  open: boolean;
  routing: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  telemetry?: KernelTelemetrySnapshot;
  channels?: readonly ChannelMixerState[];
  recordingMode?: RecordingMode;
  onClose: () => void;
  onChangeRouting: (next: UniversalRoutingGraphConfig) => void;
  onUpdateSlotParams?: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
  onUpdateConnectionParams?: (
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: 'pre-insert' | 'post-insert';
      chainBypassed?: boolean;
    }
  ) => void;
  onUpdateReturnState?: (
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ) => void;
  onResetRouting: () => void;
}

type RoutingTab = 'overview' | 'inserts' | 'catalog' | 'graph' | 'buses' | 'returns' | 'master';

const PROCESSOR_CATEGORY_LABELS: Record<string, string> = {
  all: 'Todos',
  eq: 'Ecualización',
  dynamics: 'Dinámica',
  saturation: 'Saturación',
  time: 'Reverb / Delay',
  modulation: 'Modulación',
  utility: 'Utilidad',
};

const BUS_CATEGORY_LABELS: Record<BusCategory, string> = {
  machine: 'Machine Buses (Originales)',
  auxiliary: 'Auxiliary Buses',
  subgroup: 'Subgroup Buses',
  fx: 'FX Buses (Efectos Compartidos)',
};

const CONVERSION_LABELS: Record<ChannelConversionMode, string> = {
  auto: 'Automática (Mono/Estéreo)',
  'mono-to-stereo-pan': 'Mono → Estéreo (Pan)',
  'stereo-to-mono-sum': 'Estéreo → Mono (Suma L+R)',
  'left-only': 'Solo Canal L',
  'right-only': 'Solo Canal R',
};

let uiUniqueCounter = 1;
function nextUiId(prefix: string): string {
  uiUniqueCounter += 1;
  return `${prefix}-${Date.now()}-${uiUniqueCounter}`;
}

function levelToMeterPct(vuRatio: number): number {
  if (vuRatio <= 0.0005) return 0;
  // 0 VU (ratio = 1.0) maps to ~76% bar width, peak +3/+6 VU fills 100%
  const db = 20 * Math.log10(Math.max(0.0005, vuRatio));
  const norm = (db + 42) / 50; // -42 dB -> 0%, +8 dB -> 100%
  return Math.max(0, Math.min(100, norm * 100));
}

function formatVuDb(vuRatio: number): string {
  if (vuRatio <= 0.0005) return '-∞ dB';
  const db = 20 * Math.log10(vuRatio);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export const UniversalRoutingDialog: React.FC<UniversalRoutingDialogProps> = ({
  open,
  routing,
  machineProfile,
  telemetry,
  channels,
  recordingMode,
  onClose,
  onChangeRouting,
  onUpdateSlotParams,
  onUpdateConnectionParams,
  onUpdateReturnState,
  onResetRouting,
}) => {
  const [tab, setTab] = useState<RoutingTab>('overview');
  const [selectedPointId, setSelectedPointId] = useState<string>(
    machineProfile.insertionPoints[1]?.id ?? 'ch-1:post-preamp'
  );
  const [busAssignError, setBusAssignError] = useState<string | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [masterAddProcType, setMasterAddProcType] =
    useState<UniversalProcessorType>('opto-compressor');
  const [insertAddProcType, setInsertAddProcType] =
    useState<UniversalProcessorType>('opto-compressor');

  // Catalog browser state
  const [catalogCategory, setCatalogCategory] = useState<string>('all');
  const [catalogTarget, setCatalogTarget] = useState<string>('point:master:master-bus');
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);

  // New connection builder state
  const [newConnType, setNewConnType] = useState<RoutingConnectionType>('send');
  const [newSrcId, setNewSrcId] = useState<string>('ch-1');
  const [newDstId, setNewDstId] = useState<string>('fx-bus-1');
  const [newFmt, setNewFmt] = useState<SignalChannelFormat>('stereo');
  const [newConv, setNewConv] = useState<ChannelConversionMode>('mono-to-stereo-pan');
  const [newPreFader, setNewPreFader] = useState<boolean>(false);
  const [newInsertTap, setNewInsertTap] = useState<'pre-insert' | 'post-insert'>('post-insert');

  // New bus builder state
  const [newBusCat, setNewBusCat] = useState<Exclude<BusCategory, 'machine'>>('subgroup');
  const [newBusFmt, setNewBusFmt] = useState<SignalChannelFormat>('stereo');
  const [newBusLabel, setNewBusLabel] = useState<string>('Subgrupo Vocal/Coros');

  const catalog = getRegisteredUniversalCatalog();

  const allNodes = useMemo(
    () => buildRoutingNodesForMachine(machineProfile, routing),
    [machineProfile, routing]
  );

  if (!open) return null;

  const cloneRouting = (): UniversalRoutingGraphConfig =>
    JSON.parse(JSON.stringify(routing)) as UniversalRoutingGraphConfig;

  const cleanupOrphanSlots = (next: UniversalRoutingGraphConfig, candidateSlotId: string) => {
    const stillUsed =
      next.connections.some((c) => c.processorSlotIds?.includes(candidateSlotId)) ||
      next.buses.some((b) => b.insertSlotIds.includes(candidateSlotId)) ||
      next.returns.some((r) => r.insertSlotIds.includes(candidateSlotId));
    if (!stillUsed && !candidateSlotId.startsWith('slot-ch')) {
      next.processorSlots = next.processorSlots.filter((s) => s.id !== candidateSlotId);
    }
  };

  const selectedPoint =
    machineProfile.insertionPoints.find((p) => p.id === selectedPointId) ??
    machineProfile.insertionPoints[0];

  const getInsertConnectionForPoint = (pointId: string): RoutingConnection | undefined =>
    routing.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);

  const getSlotById = (slotId: string): ProcessorRackSlotConfig | undefined =>
    routing.processorSlots.find((s) => s.id === slotId);

  const ensureInsertConnection = (
    next: UniversalRoutingGraphConfig,
    pointId: string
  ): RoutingConnection => {
    let conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    const pointMeta = machineProfile.insertionPoints.find((p) => p.id === pointId);
    if (!conn) {
      conn = {
        id: nextUiId(`conn-insert-${pointId}`),
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: pointMeta?.channelFormat ?? 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: pointMeta?.virtualExternal ?? true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [],
      };
      next.connections.push(conn);
    }
    if (!conn.processorSlotIds) conn.processorSlotIds = [];
    return conn;
  };

  const handleAddProcessorToInsertPoint = (
    pointId: string,
    processorType: UniversalProcessorType
  ) => {
    const next = cloneRouting();
    const slotId = nextUiId('slot');
    const desc = getProcessorDescriptor(processorType);
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType,
      bypassed: false,
      params: getDefaultParamsForProcessor(processorType),
    });

    const conn = ensureInsertConnection(next, pointId);
    conn.processorSlotIds!.push(slotId);
    conn.enabled = true;
    onChangeRouting(next);
  };

  const handleToggleInsertChainBypass = (pointId: string) => {
    const next = cloneRouting();
    const conn = ensureInsertConnection(next, pointId);
    conn.chainBypassed = !conn.chainBypassed;
    onChangeRouting(next);
  };

  const handleReorderInsertPointSlot = (
    pointId: string,
    index: number,
    delta: -1 | 1
  ) => {
    const next = cloneRouting();
    const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    const list = conn?.processorSlotIds;
    if (!list) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const tmp = list[index];
    list[index] = list[targetIdx];
    list[targetIdx] = tmp;
    onChangeRouting(next);
  };

  const handleRemoveSlotFromInsertPoint = (pointId: string, slotId: string) => {
    const next = cloneRouting();
    const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    if (conn?.processorSlotIds) {
      conn.processorSlotIds = conn.processorSlotIds.filter((id) => id !== slotId);
    }
    cleanupOrphanSlots(next, slotId);
    onChangeRouting(next);
  };

  const handleUpdateSlot = (
    slotId: string,
    patch: Partial<ProcessorRackSlotConfig>,
    replaceParamsOnTypeChange = true
  ) => {
    const existing = routing.processorSlots.find((s) => s.id === slotId);
    if (!existing) return;
    const isTypeChange =
      replaceParamsOnTypeChange &&
      Boolean(patch.processorType) &&
      patch.processorType !== existing.processorType;

    if (!isTypeChange && onUpdateSlotParams && (patch.params || patch.bypassed !== undefined)) {
      onUpdateSlotParams(slotId, patch.params ?? {}, patch.bypassed);
      return;
    }

    const next = cloneRouting();
    const slot = next.processorSlots.find((s) => s.id === slotId);
    if (!slot) return;
    if (isTypeChange && patch.processorType) {
      slot.processorType = patch.processorType;
      slot.params = getDefaultParamsForProcessor(patch.processorType);
      slot.bypassed = false;
    }
    if (patch.bypassed !== undefined) slot.bypassed = patch.bypassed;
    if (patch.params) slot.params = { ...slot.params, ...patch.params };
    onChangeRouting(next);
  };

  const handlePatchConnection = (
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: 'pre-insert' | 'post-insert';
      chainBypassed?: boolean;
    }
  ) => {
    if (onUpdateConnectionParams) {
      onUpdateConnectionParams(connId, patch);
      return;
    }
    const next = cloneRouting();
    const target = next.connections.find((c) => c.id === connId);
    if (!target) return;
    if (patch.enabled !== undefined) target.enabled = patch.enabled;
    if (patch.gain !== undefined) target.params.gain = patch.gain;
    if (patch.pan !== undefined) target.params.pan = patch.pan;
    if (patch.preFader !== undefined) target.params.preFader = patch.preFader;
    if (patch.insertTap !== undefined) target.params.insertTap = patch.insertTap;
    if (patch.chainBypassed !== undefined) target.chainBypassed = patch.chainBypassed;
    onChangeRouting(next);
  };

  const handlePatchReturn = (
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ) => {
    if (onUpdateReturnState) {
      onUpdateReturnState(retId, patch);
      return;
    }
    const next = cloneRouting();
    const target = next.returns.find((r) => r.id === retId);
    if (!target) return;
    if (patch.volume !== undefined) target.volume = patch.volume;
    if (patch.pan !== undefined) target.pan = patch.pan;
    if (patch.mute !== undefined) target.mute = patch.mute;
    if (patch.solo !== undefined) target.solo = patch.solo;
    if (patch.chainBypassed !== undefined) target.chainBypassed = patch.chainBypassed;
    onChangeRouting(next);
  };

  const handleInsertFromCatalog = (processorType: UniversalProcessorType) => {
    const desc = getProcessorDescriptor(processorType);
    if (catalogTarget.startsWith('point:')) {
      const pointId = catalogTarget.slice('point:'.length);
      handleAddProcessorToInsertPoint(pointId, processorType);
      const ptLabel =
        machineProfile.insertionPoints.find((p) => p.id === pointId)?.label ?? pointId;
      setCatalogNotice(`"${desc.name}" insertado en ${ptLabel}.`);
    } else if (catalogTarget.startsWith('bus:')) {
      const busId = catalogTarget.slice('bus:'.length);
      handleAddProcessorToTargetList('bus', busId, processorType);
      const bLabel = routing.buses.find((b) => b.id === busId)?.label ?? busId;
      setCatalogNotice(`"${desc.name}" insertado en bus ${bLabel}.`);
    } else if (catalogTarget.startsWith('return:')) {
      const retId = catalogTarget.slice('return:'.length);
      handleAddProcessorToTargetList('return', retId, processorType);
      const rLabel = routing.returns.find((r) => r.id === retId)?.label ?? retId;
      setCatalogNotice(`"${desc.name}" insertado en ${rLabel}.`);
    }
  };

  const handleAddConnection = () => {
    setGraphError(null);
    const srcNode = allNodes.find((n) => n.id === newSrcId);
    const dstNode = allNodes.find((n) => n.id === newDstId);
    const candidate: RoutingConnection = {
      id: nextUiId(`conn-${newConnType}`),
      type: newConnType,
      sourceNodeId: newSrcId,
      destinationNodeId: newDstId,
      signalType:
        newConnType === 'send'
          ? 'aux-feed'
          : newConnType === 'return'
          ? 'fx-return'
          : newConnType === 'output'
          ? 'master-feed'
          : 'bus-sum',
      channelFormat: newFmt,
      conversionMode: newConv,
      enabled: true,
      virtualExternal: Boolean(
        srcNode?.virtualExternal || dstNode?.virtualExternal || newConnType === 'send'
      ),
      params: {
        gain: 0.75,
        pan: 0,
        preFader: newPreFader,
        insertTap: newInsertTap,
      },
    };

    const check = validateRoutingConnection(machineProfile, routing, candidate);
    if (!check.valid) {
      setGraphError(check.reason ?? 'Conexión inválida o cíclica.');
      return;
    }

    const next = cloneRouting();
    next.connections.push(candidate);
    onChangeRouting(next);
  };

  const handleAddUniversalBus = () => {
    const next = cloneRouting();
    const id = nextUiId(newBusCat);
    const defaultSlotId = nextUiId(`slot-${id}`);
    const defaultType: UniversalProcessorType =
      newBusCat === 'fx' ? 'stereo-chorus' : 'opto-compressor';

    next.processorSlots.push({
      id: defaultSlotId,
      label: `Rack · ${newBusLabel}`,
      processorType: defaultType,
      bypassed: newBusCat !== 'fx',
      params: getDefaultParamsForProcessor(defaultType),
    });

    const newBus: UniversalBusConfig = {
      id,
      label: newBusLabel.trim() || `${newBusCat.toUpperCase()} Bus`,
      category: newBusCat,
      channelFormat: newBusFmt,
      assignToRecordTrack: null,
      targetNodeId: newBusCat === 'fx' ? 'return-1' : 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: [defaultSlotId],
      virtualExternal: true,
    };
    next.buses.push(newBus);

    if (newBusCat === 'fx') {
      next.returns.push({
        id: nextUiId('return'),
        label: `RTN · ${newBus.label}`,
        sourceBusId: id,
        destinationNodeId: 'master-bus',
        channelFormat: newBusFmt,
        volume: 0.75,
        pan: 0,
        mute: false,
        solo: false,
        chainBypassed: false,
        insertSlotIds: [],
      });
    }

    setNewBusLabel('Nuevo Bus Universal');
    onChangeRouting(next);
  };

  const handleAddProcessorToTargetList = (
    targetKind: 'bus' | 'return',
    targetId: string,
    processorType: UniversalProcessorType
  ) => {
    const next = cloneRouting();
    const slotId = nextUiId(`slot-${targetKind}`);
    const desc = getProcessorDescriptor(processorType);
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType,
      bypassed: false,
      params: getDefaultParamsForProcessor(processorType),
    });
    if (targetKind === 'bus') {
      const bus = next.buses.find((b) => b.id === targetId);
      if (bus) bus.insertSlotIds.push(slotId);
    } else {
      const ret = next.returns.find((r) => r.id === targetId);
      if (ret) ret.insertSlotIds.push(slotId);
    }
    onChangeRouting(next);
  };

  const handleReorderTargetList = (
    targetKind: 'bus' | 'return',
    targetId: string,
    index: number,
    delta: -1 | 1
  ) => {
    const next = cloneRouting();
    const list =
      targetKind === 'bus'
        ? next.buses.find((b) => b.id === targetId)?.insertSlotIds
        : next.returns.find((r) => r.id === targetId)?.insertSlotIds;
    if (!list) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const tmp = list[index];
    list[index] = list[targetIdx];
    list[targetIdx] = tmp;
    onChangeRouting(next);
  };

  const handleAddReturnChannel = () => {
    const next = cloneRouting();
    const firstFxBus = next.buses.find((b) => b.category === 'fx' || b.category === 'auxiliary');
    next.returns.push({
      id: nextUiId('return'),
      label: `RTN ${next.returns.length + 1} · Aux/FX`,
      sourceBusId: firstFxBus?.id ?? 'fx-bus-1',
      destinationNodeId: 'master-bus',
      channelFormat: 'stereo',
      volume: 0.75,
      pan: 0,
      mute: false,
      solo: false,
      chainBypassed: false,
      insertSlotIds: [],
    });
    onChangeRouting(next);
  };

  const renderSlotEditor = (
    slot: ProcessorRackSlotConfig,
    index: number,
    totalInChain: number,
    onMoveUp?: () => void,
    onMoveDown?: () => void,
    onRemove?: () => void
  ) => {
    const desc = getProcessorDescriptor(slot.processorType);
    return (
      <div
        key={slot.id}
        className="p-3 rounded-[3px] bg-[#13161c] border border-white/10 flex flex-col gap-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-mono tabular-nums text-stone-500 shrink-0">
              #{index + 1}
            </span>
            <select
              aria-label={`Procesador para ${slot.label}`}
              value={slot.processorType}
              onChange={(e) =>
                handleUpdateSlot(slot.id, {
                  processorType: e.target.value as UniversalProcessorType,
                })
              }
              className="px-2 py-1 text-xs font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px] cursor-pointer"
            >
              {catalog.map((p) => (
                <option key={p.type} value={p.type}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="text-[11px] font-mono text-stone-400 truncate">
              {desc.description}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onMoveUp && (
              <button
                type="button"
                aria-label="Subir procesador en cadena"
                disabled={index === 0}
                onClick={onMoveUp}
                className="px-2 py-1 text-[11px] font-mono bg-[#232730] text-stone-200 border border-white/10 rounded-[2px] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                ↑
              </button>
            )}
            {onMoveDown && (
              <button
                type="button"
                aria-label="Bajar procesador en cadena"
                disabled={index >= totalInChain - 1}
                onClick={onMoveDown}
                className="px-2 py-1 text-[11px] font-mono bg-[#232730] text-stone-200 border border-white/10 rounded-[2px] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                ↓
              </button>
            )}
            <button
              type="button"
              onClick={() => handleUpdateSlot(slot.id, { bypassed: !slot.bypassed }, false)}
              className={`px-2.5 py-1 text-[11px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap ${
                slot.bypassed
                  ? 'bg-[#262a33] border-white/15 text-stone-400'
                  : 'bg-amber-500 border-amber-400 text-[#14161a]'
              }`}
            >
              {slot.bypassed ? 'BYPASSED' : 'ACTIVO'}
            </button>
            {onRemove && (
              <button
                type="button"
                onClick={onRemove}
                className="px-2 py-1 text-[11px] font-mono text-red-400 hover:text-red-300 cursor-pointer"
              >
                Quitar
              </button>
            )}
          </div>
        </div>

        {desc.params.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2 border-t border-white/10">
            {desc.params.map((p) => {
              const cur = slot.params[p.key] ?? p.defaultValue;
              const formatted =
                p.unit === '%'
                  ? `${Math.round(cur * (p.max <= 1 ? 100 : 1))}%`
                  : `${cur.toFixed(p.step < 1 ? 1 : 0)} ${p.unit}`.trim();
              return (
                <label
                  key={p.key}
                  className="flex flex-col gap-1 text-[11px] font-mono text-stone-300"
                >
                  <div className="flex items-center justify-between">
                    <span>{p.label}</span>
                    <span className="tabular-nums text-amber-300 font-semibold">
                      {formatted}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={p.min}
                    max={p.max}
                    step={p.step}
                    value={cur}
                    onChange={(e) =>
                      handleUpdateSlot(
                        slot.id,
                        { params: { [p.key]: Number(e.target.value) } },
                        false
                      )
                    }
                    className="w-full accent-amber-500 cursor-pointer"
                  />
                </label>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const activePointConn = selectedPoint ? getInsertConnectionForPoint(selectedPoint.id) : undefined;
  const activePointSlots = (activePointConn?.processorSlotIds ?? [])
    .map(getSlotById)
    .filter((s): s is ProcessorRackSlotConfig => Boolean(s));

  const masterConn = getInsertConnectionForPoint('master:master-bus');
  const masterSlots = (masterConn?.processorSlotIds ?? [])
    .map(getSlotById)
    .filter((s): s is ProcessorRackSlotConfig => Boolean(s));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="universal-routing-title"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-5xl rounded-[4px] bg-[#181b20] border border-white/15 p-5 shadow-2xl max-h-[92vh] flex flex-col gap-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/10 shrink-0">
          <div>
            <h2
              id="universal-routing-title"
              className="text-base font-display font-bold text-stone-100"
            >
              Sistema Universal de Ruteo de Audio y Rack DSP
            </h2>
            <p className="text-xs font-mono text-stone-400 mt-0.5">
              {machineProfile.displayName} · {machineProfile.channelCount} canales ·{' '}
              {machineProfile.trackCount} pistas · Ruteo modular con compensación PDC y rampas sin clics
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onResetRouting}
              className="px-3 py-1.5 text-xs font-mono text-stone-300 bg-[#232730] hover:bg-[#2e333f] rounded-[2px] border border-white/10 whitespace-nowrap cursor-pointer"
            >
              Restaurar Ruteo Base
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1 bg-[#101216] p-1 rounded-[3px] border border-white/10 w-fit shrink-0">
          {(
            [
              { id: 'overview', label: 'Vista General y Flujo' },
              { id: 'inserts', label: 'Inserciones (Rack)' },
              { id: 'catalog', label: 'Catálogo DSP' },
              { id: 'graph', label: 'Conexiones y Envíos' },
              { id: 'buses', label: 'Buses (4 Categorías)' },
              { id: 'returns', label: 'Retornos FX' },
              { id: 'master', label: 'Master y Medidores' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-[2px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                tab === t.id
                  ? 'bg-amber-500 text-[#14161a] font-bold'
                  : 'text-stone-300 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-4">
          {tab === 'overview' && (
            <div className="flex flex-col gap-4">
              {/* Section 9: Clear Signal Isolation Strip (Input/Record vs Playback/Monitor vs Mixdown/Master) */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-3 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-display font-bold text-red-300">
                      A. ENTRADA / GRABACIÓN
                    </span>
                    <span className="text-[10px] font-mono text-stone-400">
                      {recordingMode === 'four-channel' ? 'MODO 4 CH REC' : 'MODO SYNC'}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-stone-300">
                    Solo las entradas asignadas a pistas o buses con{' '}
                    <span className="text-amber-300">Grabar en Pista</span> quedan registradas en la cinta magnética.
                  </p>
                  <div className="text-[10px] font-mono text-stone-400 pt-1 border-t border-white/10">
                    Buses grabando en pista:{' '}
                    <span className="text-stone-200 tabular-nums">
                      {routing.buses.filter((b) => b.assignToRecordTrack !== null).length}
                    </span>{' '}
                    · FX de monitorización aislados de cinta
                  </div>
                </div>

                <div className="p-3 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-display font-bold text-amber-300">
                      B. REPRODUCCIÓN / MONITORIZACIÓN
                    </span>
                    <span className="text-[10px] font-mono text-stone-400 tabular-nums">
                      {routing.connections.filter((c) => c.type === 'send' && c.enabled).length} envíos
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-stone-300">
                    Las inserciones de canal, envíos Aux/FX, subgrupos y retornos procesan la mezcla en vivo sin sobrescribir la cinta.
                  </p>
                  <div className="text-[10px] font-mono text-stone-400 pt-1 border-t border-white/10">
                    Buses activos:{' '}
                    <span className="text-stone-200 tabular-nums">
                      {routing.buses.filter((b) => !b.muted).length}/{routing.buses.length}
                    </span>{' '}
                    · Retornos:{' '}
                    <span className="text-stone-200 tabular-nums">{routing.returns.length}</span>
                  </div>
                </div>

                <div className="p-3 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-display font-bold text-emerald-300">
                      C. MIXDOWN / MASTER ESTÉREO
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab('master')}
                      className="text-[10px] font-mono text-amber-300 hover:underline cursor-pointer"
                    >
                      Abrir Master →
                    </button>
                  </div>
                  <p className="text-[11px] font-mono text-stone-300">
                    Cadena estéreo compartida por la salida en tiempo real y el render offline de mixdown.
                  </p>
                  <div className="text-[10px] font-mono text-stone-400 pt-1 border-t border-white/10 flex items-center justify-between tabular-nums">
                    <span>
                      Procesadores Master: {masterSlots.filter((s) => !s.bypassed).length}/
                      {masterSlots.length}
                    </span>
                    <span className="text-amber-300">
                      Out: {formatVuDb(telemetry?.masterLevelL ?? 0)} /{' '}
                      {formatVuDb(telemetry?.masterLevelR ?? 0)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Channels 1..N + Insert Chains + Active Sends */}
              <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                  <span className="text-xs font-display font-bold text-stone-100">
                    Canales (1–{machineProfile.channelCount}): Cadenas de Inserción y Envíos Activos
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTab('catalog')}
                      className="px-2.5 py-1 text-[11px] font-mono bg-amber-500 text-[#14161a] font-bold rounded-[2px] hover:bg-amber-400 cursor-pointer"
                    >
                      Abrir Catálogo DSP
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('graph')}
                      className="px-2.5 py-1 text-[11px] font-mono bg-[#232730] text-stone-200 border border-white/10 rounded-[2px] hover:bg-[#2d323e] cursor-pointer"
                    >
                      + Nuevo Envío / Conexión
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {Array.from({ length: machineProfile.channelCount }, (_, chIdx) => {
                    const chNum = chIdx + 1;
                    const chNodeId = `ch-${chNum}`;
                    const mixerCh = channels?.[chIdx];
                    const chPoints = machineProfile.insertionPoints.filter(
                      (pt) =>
                        pt.id.startsWith(`ch-${chNum}:`) || pt.id.startsWith(`tape-${chNum}:`)
                    );
                    const chSends = routing.connections.filter(
                      (c) =>
                        (c.type === 'send' || c.type === 'bus') && c.sourceNodeId === chNodeId
                    );

                    return (
                      <div
                        key={chNodeId}
                        className="p-3 rounded-[3px] bg-[#171a21] border border-white/10 flex flex-col gap-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-display font-bold text-stone-100">
                              CANAL {chNum}
                            </span>
                            {mixerCh && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 bg-[#0e1014] border border-white/10 rounded-[2px] text-amber-300 uppercase">
                                {mixerCh.inputSelect === 'mic-line'
                                  ? 'MIC/LINE'
                                  : mixerCh.inputSelect === 'tape'
                                  ? 'TAPE'
                                  : 'OFF'}
                              </span>
                            )}
                          </div>
                          {mixerCh && (
                            <span className="text-[10px] font-mono text-stone-400 tabular-nums">
                              Fader {Math.round(mixerCh.fader * 100)}% ·{' '}
                              {mixerCh.busLAssign !== 'off' || mixerCh.busRAssign !== 'off'
                                ? `Rec Bus: ${mixerCh.busLAssign !== 'off' ? `L→T${mixerCh.busLAssign} ` : ''}${mixerCh.busRAssign !== 'off' ? `R→T${mixerCh.busRAssign}` : ''}`
                                : 'Solo Mix'}
                            </span>
                          )}
                        </div>

                        {/* Insert chains on this channel */}
                        <div className="flex flex-col gap-1">
                          <span className="text-[10px] font-mono text-stone-400 uppercase">
                            Puntos de Inserción
                          </span>
                          {chPoints.map((pt) => {
                            const conn = getInsertConnectionForPoint(pt.id);
                            const slots = (conn?.processorSlotIds ?? [])
                              .map(getSlotById)
                              .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
                            return (
                              <div
                                key={pt.id}
                                className="flex items-center justify-between gap-2 text-[11px] font-mono bg-[#111318] px-2 py-1 rounded-[2px] border border-white/5"
                              >
                                <span className="text-stone-300 truncate">
                                  {pt.label.replace(`Canal ${chNum} · `, '')}:{' '}
                                  <span className="text-amber-200">
                                    {slots.length === 0
                                      ? 'Directo'
                                      : slots
                                          .map((s) =>
                                            s.bypassed
                                              ? `[${getProcessorDescriptor(s.processorType).name} (OFF)]`
                                              : getProcessorDescriptor(s.processorType).name
                                          )
                                          .join(' → ')}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedPointId(pt.id);
                                    setTab('inserts');
                                  }}
                                  className="text-[10px] text-amber-300 hover:underline shrink-0 cursor-pointer"
                                >
                                  Editar
                                </button>
                              </div>
                            );
                          })}
                        </div>

                        {/* Active sends & buses from this channel */}
                        <div className="flex flex-col gap-1 pt-1 border-t border-white/10">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-mono text-stone-400 uppercase">
                              Envíos y Buses ({chSends.length})
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setNewConnType('send');
                                setNewSrcId(chNodeId);
                                setTab('graph');
                              }}
                              className="text-[10px] font-mono text-amber-300 hover:underline cursor-pointer"
                            >
                              + Enviar a Bus
                            </button>
                          </div>
                          {chSends.length === 0 ? (
                            <span className="text-[10px] font-mono text-stone-500">
                              Sin envíos universales asignados.
                            </span>
                          ) : (
                            chSends.map((conn) => {
                              const dstLabel =
                                allNodes.find((n) => n.id === conn.destinationNodeId)?.label ??
                                conn.destinationNodeId;
                              return (
                                <div
                                  key={conn.id}
                                  className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono bg-[#111318] px-2 py-1 rounded-[2px] border border-white/5"
                                >
                                  <span className="text-stone-200 truncate">
                                    → {dstLabel}{' '}
                                    {conn.type === 'send' && (
                                      <span className="text-[10px] text-stone-400">
                                        ({conn.params.preFader ? 'Pre' : 'Post'} /{' '}
                                        {conn.params.insertTap === 'pre-insert'
                                          ? 'Pre-Ins'
                                          : 'Post-Ins'}
                                        )
                                      </span>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="range"
                                      aria-label={`Nivel envío ${conn.id}`}
                                      min={0}
                                      max={1.5}
                                      step={0.05}
                                      value={conn.params.gain}
                                      onChange={(e) =>
                                        handlePatchConnection(conn.id, {
                                          gain: Number(e.target.value),
                                        })
                                      }
                                      className="w-16 accent-amber-500 cursor-pointer"
                                    />
                                    <span className="tabular-nums text-[10px] text-amber-300 w-9 text-right">
                                      {Math.round(conn.params.gain * 100)}%
                                    </span>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Buses, Returns & Master Quick Control Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-2">
                  <div className="flex items-center justify-between pb-1.5 border-b border-white/10">
                    <span className="text-xs font-display font-bold text-stone-100">
                      Buses Auxiliares, Subgrupos y FX
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab('buses')}
                      className="text-[11px] font-mono text-amber-300 hover:underline cursor-pointer"
                    >
                      Gestionar Buses →
                    </button>
                  </div>
                  {routing.buses.map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between gap-2 text-[11px] font-mono bg-[#171a21] px-2.5 py-1.5 rounded-[2px] border border-white/5"
                    >
                      <span className="text-stone-200 truncate">
                        {b.label}{' '}
                        <span className="text-[10px] text-stone-400">
                          ({b.insertSlotIds.length} FX)
                        </span>
                      </span>
                      <span className="text-[10px] text-stone-300 shrink-0">
                        {b.assignToRecordTrack !== null
                          ? `REC → Pista ${b.assignToRecordTrack}`
                          : b.muted
                          ? 'MUTED'
                          : 'Monitor / Mix'}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-2">
                  <div className="flex items-center justify-between pb-1.5 border-b border-white/10">
                    <span className="text-xs font-display font-bold text-stone-100">
                      Retornos Independientes y Master
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab('returns')}
                      className="text-[11px] font-mono text-amber-300 hover:underline cursor-pointer"
                    >
                      Configurar Retornos →
                    </button>
                  </div>
                  {routing.returns.map((ret) => (
                    <div
                      key={ret.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono bg-[#171a21] px-2.5 py-1.5 rounded-[2px] border border-white/5"
                    >
                      <span className="text-stone-200 truncate">{ret.label}</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="range"
                          aria-label={`Volumen rápido ${ret.label}`}
                          min={0}
                          max={1.5}
                          step={0.02}
                          value={ret.volume}
                          onChange={(e) =>
                            handlePatchReturn(ret.id, { volume: Number(e.target.value) })
                          }
                          className="w-20 accent-amber-500 cursor-pointer"
                        />
                        <span className="tabular-nums text-amber-300 w-9 text-right">
                          {Math.round(ret.volume * 100)}%
                        </span>
                        <button
                          type="button"
                          onClick={() => handlePatchReturn(ret.id, { mute: !ret.mute })}
                          className={`px-1.5 py-0.5 text-[10px] rounded-[2px] cursor-pointer ${
                            ret.mute ? 'bg-red-700 text-white' : 'bg-[#262a34] text-stone-300'
                          }`}
                        >
                          M
                        </button>
                      </div>
                    </div>
                  ))}
                  <div className="mt-1 pt-2 border-t border-white/10 flex items-center justify-between text-[11px] font-mono">
                    <span className="text-stone-300">
                      Cadena Master:{' '}
                      <span className="text-amber-200">
                        {masterSlots.length === 0
                          ? 'Directo'
                          : masterSlots
                              .map((s) => getProcessorDescriptor(s.processorType).name)
                              .join(' → ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setTab('master')}
                      className="text-amber-300 hover:underline shrink-0 cursor-pointer"
                    >
                      Editar Master
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'catalog' && (
            <div className="flex flex-col gap-4">
              {/* Target selector & Category filter */}
              <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-wrap items-end justify-between gap-3">
                <label className="flex-1 min-w-[240px] text-[11px] font-mono text-stone-300">
                  Destino donde insertar el procesador seleccionado:
                  <select
                    aria-label="Destino del catálogo DSP"
                    value={catalogTarget}
                    onChange={(e) => {
                      setCatalogNotice(null);
                      setCatalogTarget(e.target.value);
                    }}
                    className="mt-1 w-full px-2.5 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                  >
                    <optgroup label="Puntos de Inserción (Canales, Cinta y Master)">
                      {machineProfile.insertionPoints.map((pt) => (
                        <option key={pt.id} value={`point:${pt.id}`}>
                          {pt.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Buses Auxiliares, Subgrupos y FX">
                      {routing.buses
                        .filter((b) => b.category !== 'machine')
                        .map((b) => (
                          <option key={b.id} value={`bus:${b.id}`}>
                            Bus · {b.label}
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="Retornos Independientes">
                      {routing.returns.map((r) => (
                        <option key={r.id} value={`return:${r.id}`}>
                          Retorno · {r.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>

                <div className="flex flex-wrap items-center gap-1">
                  {(['all', 'eq', 'dynamics', 'saturation', 'time', 'modulation'] as const).map(
                    (cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCatalogCategory(cat)}
                        className={`px-2.5 py-1.5 text-[11px] font-mono rounded-[2px] border cursor-pointer ${
                          catalogCategory === cat
                            ? 'bg-amber-500 text-[#14161a] border-amber-400 font-bold'
                            : 'bg-[#171a21] text-stone-300 border-white/10 hover:text-white'
                        }`}
                      >
                        {PROCESSOR_CATEGORY_LABELS[cat] ?? cat}
                      </button>
                    )
                  )}
                </div>
              </div>

              {catalogNotice && (
                <div className="px-3 py-2 text-xs font-mono text-emerald-200 bg-emerald-950/40 border border-emerald-500/40 rounded-[3px] flex items-center justify-between gap-2">
                  <span>{catalogNotice}</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (catalogTarget.startsWith('point:master')) {
                        setTab('master');
                      } else if (catalogTarget.startsWith('point:')) {
                        setSelectedPointId(catalogTarget.slice('point:'.length));
                        setTab('inserts');
                      } else if (catalogTarget.startsWith('bus:')) {
                        setTab('buses');
                      } else if (catalogTarget.startsWith('return:')) {
                        setTab('returns');
                      }
                    }}
                    className="text-amber-300 hover:underline font-bold cursor-pointer"
                  >
                    Ajustar Parámetros →
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {catalog
                  .filter(
                    (p) =>
                      p.type !== 'bypass' &&
                      (catalogCategory === 'all' || p.category === catalogCategory)
                  )
                  .map((proc) => (
                    <div
                      key={proc.type}
                      className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col justify-between gap-3"
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-display font-bold text-stone-100">
                            {proc.name}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 bg-[#1b1f28] text-amber-300 border border-white/10 rounded-[2px] shrink-0 uppercase">
                            {PROCESSOR_CATEGORY_LABELS[proc.category] ?? proc.category}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-stone-400">{proc.description}</p>
                        <div className="text-[10px] font-mono text-stone-500 pt-1">
                          Parámetros: {proc.params.map((pm) => pm.label).join(', ')} ·{' '}
                          {proc.stereoCapable ? 'Estéreo/Mono' : 'Mono'}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleInsertFromCatalog(proc.type)}
                        className="w-full py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 cursor-pointer"
                      >
                        + Insertar en Destino
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {tab === 'inserts' && (
            <div className="grid grid-cols-1 lg:grid-cols-[310px_1fr] gap-4 items-start">
              {/* Left: Declared Machine Insertion Points */}
              <div className="flex flex-col gap-1.5 bg-[#121419] p-2.5 rounded-[3px] border border-white/10 max-h-[58vh] overflow-y-auto">
                <span className="text-[11px] font-display font-bold text-stone-300 px-1 pb-1 border-b border-white/10">
                  Puntos Declarados por {machineProfile.displayName}
                </span>
                {machineProfile.insertionPoints.map((pt) => {
                  const conn = getInsertConnectionForPoint(pt.id);
                  const activeCount = (conn?.processorSlotIds ?? []).filter((sid) => {
                    const sl = getSlotById(sid);
                    return sl && !sl.bypassed && sl.processorType !== 'bypass';
                  }).length;
                  const isSel = selectedPoint?.id === pt.id;
                  return (
                    <button
                      key={pt.id}
                      type="button"
                      onClick={() => setSelectedPointId(pt.id)}
                      className={`text-left px-2.5 py-2 rounded-[2px] border transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-amber-500/15 border-amber-500/70 text-stone-100'
                          : 'bg-[#171a21] border-white/5 text-stone-300 hover:bg-[#1e222b]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-medium">
                        <span className="truncate">{pt.label}</span>
                        {conn?.chainBypassed ? (
                          <span className="text-[10px] font-mono text-stone-500 shrink-0">
                            BYPASS
                          </span>
                        ) : (
                          activeCount > 0 && (
                            <span className="text-[10px] font-mono tabular-nums text-amber-300 shrink-0">
                              {activeCount} FX
                            </span>
                          )
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-stone-400 mt-0.5">
                        {pt.channelFormat.toUpperCase()} ·{' '}
                        {pt.virtualExternal ? 'Conexión Externa Virtual' : 'Jack Físico Original'}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Right: Serial Insert Rack for Selected Insertion Point */}
              {selectedPoint && (
                <div className="flex flex-col gap-3 bg-[#121419] p-4 rounded-[3px] border border-white/10">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-white/10">
                    <div>
                      <h3 className="text-sm font-display font-bold text-stone-100">
                        {selectedPoint.label}
                      </h3>
                      <p className="text-xs font-mono text-stone-400 mt-0.5">
                        {selectedPoint.signalPositionDescription} ·{' '}
                        {selectedPoint.virtualExternal
                          ? 'Parche externo virtual (arquitectura histórica preservada)'
                          : 'Punto físico real del equipo'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleInsertChainBypass(selectedPoint.id)}
                        className={`px-2.5 py-1.5 text-[11px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap ${
                          activePointConn?.chainBypassed
                            ? 'bg-[#262a33] border-white/15 text-stone-400'
                            : 'bg-emerald-600/25 border-emerald-500/50 text-emerald-300'
                        }`}
                      >
                        {activePointConn?.chainBypassed ? 'CADENA BYPASSED' : 'CADENA ACTIVA'}
                      </button>

                      <select
                        aria-label="Añadir procesador al punto de inserción"
                        value={insertAddProcType}
                        onChange={(e) => setInsertAddProcType(e.target.value)}
                        className="px-2 py-1.5 text-xs font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                      >
                        {catalog
                          .filter((p) => p.type !== 'bypass')
                          .map((p) => (
                            <option key={p.type} value={p.type}>
                              + {p.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          handleAddProcessorToInsertPoint(selectedPoint.id, insertAddProcType)
                        }
                        className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
                      >
                        Insertar en Serie
                      </button>
                    </div>
                  </div>

                  {activePointSlots.length === 0 ? (
                    <p className="text-xs font-mono text-stone-400 py-4">
                      Sin procesadores en cadena para este punto. Seleccioná cualquier procesador del catálogo universal arriba para insertarlo en audio real.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {activePointSlots.map((slot, idx) =>
                        renderSlotEditor(
                          slot,
                          idx,
                          activePointSlots.length,
                          () => handleReorderInsertPointSlot(selectedPoint.id, idx, -1),
                          () => handleReorderInsertPointSlot(selectedPoint.id, idx, 1),
                          () => handleRemoveSlotFromInsertPoint(selectedPoint.id, slot.id)
                        )
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'graph' && (
            <div className="flex flex-col gap-4">
              {graphError && (
                <div className="px-3 py-2 text-xs font-mono text-red-200 bg-red-950/50 border border-red-500/40 rounded-[3px]">
                  {graphError}
                </div>
              )}

              {/* Quick Connection Builder */}
              <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3">
                <div className="text-xs font-display font-bold text-stone-200">
                  Crear Nueva Conexión en el Grafo (SEND / RETURN / BUS / OUTPUT)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-end">
                  <label className="text-[11px] font-mono text-stone-400">
                    Tipo
                    <select
                      value={newConnType}
                      onChange={(e) => {
                        setGraphError(null);
                        setNewConnType(e.target.value as RoutingConnectionType);
                      }}
                      className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      <option value="send">SEND (Envío paralelo)</option>
                      <option value="bus">BUS (Suma / Subgrupo)</option>
                      <option value="return">RETURN (Retorno)</option>
                      <option value="output">OUTPUT (Salida)</option>
                    </select>
                  </label>
                  <label className="text-[11px] font-mono text-stone-400">
                    Origen
                    <select
                      value={newSrcId}
                      onChange={(e) => {
                        setGraphError(null);
                        setNewSrcId(e.target.value);
                      }}
                      className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      {allNodes
                        .filter((n) => n.kind !== 'output' && n.kind !== 'insert-point')
                        .map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.label}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="text-[11px] font-mono text-stone-400">
                    Destino
                    <select
                      value={newDstId}
                      onChange={(e) => {
                        setGraphError(null);
                        setNewDstId(e.target.value);
                      }}
                      className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      {allNodes
                        .filter(
                          (n) =>
                            n.kind === 'bus' ||
                            n.kind === 'master' ||
                            (newConnType === 'output' && n.kind === 'output')
                        )
                        .map((n) => {
                          const isCyclic = wouldCreateRoutingCycle(routing, newSrcId, n.id);
                          return (
                            <option key={n.id} value={n.id}>
                              {n.label}
                              {isCyclic ? ' (Ciclo bloqueado)' : ''}
                            </option>
                          );
                        })}
                    </select>
                  </label>
                  <label className="text-[11px] font-mono text-stone-400">
                    Formato
                    <select
                      value={newFmt}
                      onChange={(e) => setNewFmt(e.target.value as SignalChannelFormat)}
                      className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      <option value="mono">Mono</option>
                      <option value="stereo">Estéreo</option>
                    </select>
                  </label>
                  <label className="text-[11px] font-mono text-stone-400">
                    Conversión
                    <select
                      value={newConv}
                      onChange={(e) => setNewConv(e.target.value as ChannelConversionMode)}
                      className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      {Object.entries(CONVERSION_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </label>

                  {newConnType === 'send' && (
                    <>
                      <label className="text-[11px] font-mono text-stone-400">
                        Toma Fader
                        <select
                          value={newPreFader ? 'pre' : 'post'}
                          onChange={(e) => setNewPreFader(e.target.value === 'pre')}
                          className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                        >
                          <option value="post">Post-Fader</option>
                          <option value="pre">Pre-Fader</option>
                        </select>
                      </label>
                      <label className="text-[11px] font-mono text-stone-400">
                        Toma Inserciones
                        <select
                          value={newInsertTap}
                          onChange={(e) =>
                            setNewInsertTap(e.target.value as 'pre-insert' | 'post-insert')
                          }
                          className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                        >
                          <option value="post-insert">Post-Inserts</option>
                          <option value="pre-insert">Pre-Inserts</option>
                        </select>
                      </label>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={handleAddConnection}
                    className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
                  >
                    Conectar
                  </button>
                </div>
              </div>

              {/* Active Connections Table */}
              <div className="bg-[#121419] p-3.5 rounded-[3px] border border-white/10 overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-white/15 text-stone-400 font-mono">
                      <th className="py-2 pr-3">Estado</th>
                      <th className="py-2 pr-3">Tipo</th>
                      <th className="py-2 pr-3">Origen → Destino</th>
                      <th className="py-2 pr-3">Toma / Formato</th>
                      <th className="py-2 pr-3">Ganancia</th>
                      <th className="py-2 pr-3">Pan</th>
                      <th className="py-2">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 font-mono">
                    {routing.connections.map((conn) => {
                      const srcLabel =
                        allNodes.find((n) => n.id === conn.sourceNodeId)?.label ?? conn.sourceNodeId;
                      const dstLabel =
                        allNodes.find((n) => n.id === conn.destinationNodeId)?.label ??
                        conn.destinationNodeId;
                      return (
                        <tr key={conn.id}>
                          <td className="py-2 pr-3">
                            <button
                              type="button"
                              onClick={() => {
                                setGraphError(null);
                                const next = cloneRouting();
                                const target = next.connections.find((c) => c.id === conn.id);
                                if (!target) return;
                                const desired = !target.enabled;
                                if (desired) {
                                  const check = validateRoutingConnection(machineProfile, next, {
                                    ...target,
                                    enabled: true,
                                  });
                                  if (!check.valid) {
                                    setGraphError(check.reason ?? 'No se puede activar esta conexión.');
                                    return;
                                  }
                                }
                                target.enabled = desired;
                                onChangeRouting(next);
                              }}
                              className={`px-2 py-0.5 text-[10px] font-bold rounded-[2px] cursor-pointer ${
                                conn.enabled
                                  ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/40'
                                  : 'bg-[#252831] text-stone-400 border border-white/10'
                              }`}
                            >
                              {conn.enabled ? 'ACTIVA' : 'OFF'}
                            </button>
                          </td>
                          <td className="py-2 pr-3 text-amber-300 uppercase">{conn.type}</td>
                          <td className="py-2 pr-3 text-stone-200">
                            <div>
                              {srcLabel} → {dstLabel}
                            </div>
                            <div className="text-[10px] text-stone-400">
                              {conn.signalType} · {conn.virtualExternal ? 'Virtual Externo' : 'Hardware'}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-stone-300">
                            <div>
                              {conn.channelFormat.toUpperCase()} ·{' '}
                              {CONVERSION_LABELS[conn.conversionMode]}
                            </div>
                            {conn.type === 'send' && (
                              <div className="flex flex-wrap gap-1.5 mt-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handlePatchConnection(conn.id, {
                                      preFader: !conn.params.preFader,
                                    })
                                  }
                                  className="px-1.5 py-0.5 text-[10px] bg-[#232730] border border-white/10 rounded-[2px] text-amber-200 cursor-pointer"
                                >
                                  {conn.params.preFader ? 'PRE-FADER' : 'POST-FADER'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handlePatchConnection(conn.id, {
                                      insertTap:
                                        conn.params.insertTap === 'pre-insert'
                                          ? 'post-insert'
                                          : 'pre-insert',
                                    })
                                  }
                                  className="px-1.5 py-0.5 text-[10px] bg-[#232730] border border-white/10 rounded-[2px] text-sky-300 cursor-pointer"
                                >
                                  {conn.params.insertTap === 'pre-insert'
                                    ? 'PRE-INSERTS'
                                    : 'POST-INSERTS'}
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3 tabular-nums">
                            <input
                              type="range"
                              aria-label={`Ganancia ${conn.id}`}
                              min={0}
                              max={1.5}
                              step={0.05}
                              value={conn.params.gain}
                              onChange={(e) =>
                                handlePatchConnection(conn.id, { gain: Number(e.target.value) })
                              }
                              className="w-20 accent-amber-500 cursor-pointer"
                            />
                            <span className="ml-1.5 text-[11px] text-stone-300">
                              {Math.round(conn.params.gain * 100)}%
                            </span>
                          </td>
                          <td className="py-2 pr-3 tabular-nums">
                            <input
                              type="range"
                              aria-label={`Pan ${conn.id}`}
                              min={-1}
                              max={1}
                              step={0.05}
                              value={conn.params.pan}
                              onChange={(e) =>
                                handlePatchConnection(conn.id, { pan: Number(e.target.value) })
                              }
                              className="w-16 accent-amber-500 cursor-pointer"
                            />
                          </td>
                          <td className="py-2">
                            {conn.type !== 'insert' && conn.type !== 'output' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = cloneRouting();
                                  next.connections = next.connections.filter((c) => c.id !== conn.id);
                                  onChangeRouting(next);
                                }}
                                className="text-red-400 hover:text-red-300 cursor-pointer"
                              >
                                Borrar
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'buses' && (
            <div className="flex flex-col gap-4">
              {busAssignError && (
                <div className="px-3 py-2 text-xs font-mono text-red-200 bg-red-950/50 border border-red-500/40 rounded-[3px]">
                  {busAssignError}
                </div>
              )}

              {/* Create New Universal Bus */}
              <div className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-wrap items-end gap-3">
                <label className="text-[11px] font-mono text-stone-400">
                  Categoría
                  <select
                    value={newBusCat}
                    onChange={(e) =>
                      setNewBusCat(e.target.value as Exclude<BusCategory, 'machine'>)
                    }
                    className="mt-1 block px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                  >
                    <option value="auxiliary">Auxiliary Bus</option>
                    <option value="subgroup">Subgroup Bus</option>
                    <option value="fx">FX Bus (Efectos)</option>
                  </select>
                </label>
                <label className="text-[11px] font-mono text-stone-400">
                  Formato
                  <select
                    value={newBusFmt}
                    onChange={(e) => setNewBusFmt(e.target.value as SignalChannelFormat)}
                    className="mt-1 block px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                  >
                    <option value="stereo">Estéreo</option>
                    <option value="mono">Mono</option>
                  </select>
                </label>
                <label className="flex-1 min-w-[180px] text-[11px] font-mono text-stone-400">
                  Nombre del Bus
                  <input
                    type="text"
                    value={newBusLabel}
                    onChange={(e) => setNewBusLabel(e.target.value)}
                    className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleAddUniversalBus}
                  className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
                >
                  + Crear Bus Universal
                </button>
              </div>

              {/* 4 Bus Categories */}
              {(['machine', 'auxiliary', 'subgroup', 'fx'] as const).map((category) => {
                const catBuses = routing.buses.filter((b) => b.category === category);
                return (
                  <div
                    key={category}
                    className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3"
                  >
                    <div className="flex items-center justify-between border-b border-white/10 pb-2">
                      <span className="text-xs font-display font-bold text-amber-300">
                        {BUS_CATEGORY_LABELS[category]}
                      </span>
                      <span className="text-[11px] font-mono text-stone-400">
                        {catBuses.length} bus(es) · No consumen pistas salvo asignación explícita
                      </span>
                    </div>

                    {catBuses.map((bus) => {
                      const busSlots = bus.insertSlotIds
                        .map(getSlotById)
                        .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
                      return (
                        <div
                          key={bus.id}
                          className="p-3 rounded-[3px] bg-[#171a21] border border-white/10 flex flex-col gap-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <div className="text-xs font-display font-bold text-stone-100">
                                {bus.label}
                              </div>
                              <div className="text-[10px] font-mono text-stone-400">
                                {bus.channelFormat.toUpperCase()} ·{' '}
                                {bus.virtualExternal ? 'Bus Universal Virtual' : 'Bus Hardware'}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                              <label className="flex items-center gap-1.5 text-[11px] text-stone-300">
                                Grabar en Pista:
                                <select
                                  value={bus.assignToRecordTrack ?? ''}
                                  onChange={(e) => {
                                    setBusAssignError(null);
                                    const val =
                                      e.target.value === '' ? null : Number(e.target.value);
                                    const check = canBusAssignToRecordTrack(
                                      machineProfile,
                                      bus,
                                      routing.buses,
                                      val
                                    );
                                    if (!check.allowed) {
                                      setBusAssignError(
                                        check.reason ?? 'Asignación inválida para esta máquina.'
                                      );
                                      return;
                                    }
                                    const next = cloneRouting();
                                    const target = next.buses.find((b) => b.id === bus.id);
                                    if (target) target.assignToRecordTrack = val;
                                    onChangeRouting(next);
                                  }}
                                  className="px-2 py-1 text-[11px] bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                                >
                                  <option value="">Ninguna (Sin pista)</option>
                                  {[1, 2, 3, 4].slice(0, machineProfile.trackCount).map((t) => (
                                    <option key={t} value={t}>
                                      Pista {t}
                                    </option>
                                  ))}
                                </select>
                              </label>

                              <button
                                type="button"
                                onClick={() => {
                                  const next = cloneRouting();
                                  const target = next.buses.find((b) => b.id === bus.id);
                                  if (target) target.muted = !target.muted;
                                  onChangeRouting(next);
                                }}
                                className={`px-2 py-1 text-[11px] font-bold rounded-[2px] cursor-pointer ${
                                  bus.muted
                                    ? 'bg-red-700 text-white'
                                    : 'bg-[#262a34] text-stone-200'
                                }`}
                              >
                                {bus.muted ? 'MUTED' : 'ON'}
                              </button>

                              {category !== 'machine' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next = cloneRouting();
                                      const target = next.buses.find((b) => b.id === bus.id);
                                      if (target) target.chainBypassed = !target.chainBypassed;
                                      onChangeRouting(next);
                                    }}
                                    className={`px-2 py-1 text-[11px] font-bold rounded-[2px] border cursor-pointer ${
                                      bus.chainBypassed
                                        ? 'bg-[#262a33] border-white/15 text-stone-400'
                                        : 'bg-emerald-600/25 border-emerald-500/40 text-emerald-300'
                                    }`}
                                  >
                                    {bus.chainBypassed ? 'CADENA OFF' : 'CADENA ON'}
                                  </button>

                                  <select
                                    aria-label={`Añadir FX a ${bus.label}`}
                                    value=""
                                    onChange={(e) => {
                                      if (!e.target.value) return;
                                      handleAddProcessorToTargetList(
                                        'bus',
                                        bus.id,
                                        e.target.value as UniversalProcessorType
                                      );
                                    }}
                                    className="px-2 py-1 text-[11px] bg-[#0b0d11] text-amber-300 border border-amber-500/40 rounded-[2px]"
                                  >
                                    <option value="">+ Insertar Procesador</option>
                                    {catalog
                                      .filter((p) => p.type !== 'bypass')
                                      .map((p) => (
                                        <option key={p.type} value={p.type}>
                                          {p.name}
                                        </option>
                                      ))}
                                  </select>
                                </>
                              )}
                            </div>
                          </div>

                          {busSlots.length > 0 && (
                            <div className="flex flex-col gap-2">
                              {busSlots.map((slot, idx) =>
                                renderSlotEditor(
                                  slot,
                                  idx,
                                  busSlots.length,
                                  () => handleReorderTargetList('bus', bus.id, idx, -1),
                                  () => handleReorderTargetList('bus', bus.id, idx, 1),
                                  () => {
                                    const next = cloneRouting();
                                    const b = next.buses.find((x) => x.id === bus.id);
                                    if (b) {
                                      b.insertSlotIds = b.insertSlotIds.filter(
                                        (id) => id !== slot.id
                                      );
                                    }
                                    cleanupOrphanSlots(next, slot.id);
                                    onChangeRouting(next);
                                  }
                                )
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'returns' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#121419] p-3 rounded-[3px] border border-white/10">
                <span className="text-xs font-mono text-stone-300">
                  Cada retorno se comporta como un canal independiente (Volumen, Pan, Mute, Solo, cadena de inserciones y envío a otros buses o Master).
                </span>
                <button
                  type="button"
                  onClick={handleAddReturnChannel}
                  className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
                >
                  + Añadir Retorno FX
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {routing.returns.map((ret: UniversalReturnChannelConfig) => {
                  const retSlots = ret.insertSlotIds
                    .map(getSlotById)
                    .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
                  return (
                    <div
                      key={ret.id}
                      className="p-3.5 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3"
                    >
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                        <span className="text-sm font-display font-bold text-stone-100">
                          {ret.label}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePatchReturn(ret.id, { mute: !ret.mute })}
                            className={`px-2 py-1 text-[11px] font-mono font-bold rounded-[2px] cursor-pointer ${
                              ret.mute ? 'bg-red-600 text-white' : 'bg-[#262a34] text-stone-300'
                            }`}
                          >
                            MUTE
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePatchReturn(ret.id, { solo: !ret.solo })}
                            className={`px-2 py-1 text-[11px] font-mono font-bold rounded-[2px] cursor-pointer ${
                              ret.solo
                                ? 'bg-amber-500 text-[#14161a]'
                                : 'bg-[#262a34] text-stone-300'
                            }`}
                          >
                            SOLO
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handlePatchReturn(ret.id, { chainBypassed: !ret.chainBypassed })
                            }
                            className={`px-2 py-1 text-[11px] font-mono font-bold rounded-[2px] border cursor-pointer ${
                              ret.chainBypassed
                                ? 'bg-[#262a33] border-white/15 text-stone-400'
                                : 'bg-emerald-600/25 border-emerald-500/40 text-emerald-300'
                            }`}
                          >
                            {ret.chainBypassed ? 'FX OFF' : 'FX ON'}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-stone-400">
                        <label>
                          Recibe Bus:
                          <select
                            value={ret.sourceBusId}
                            onChange={(e) => {
                              const next = cloneRouting();
                              const target = next.returns.find((r) => r.id === ret.id);
                              if (target) target.sourceBusId = e.target.value;
                              onChangeRouting(next);
                            }}
                            className="mt-1 w-full px-2 py-1 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                          >
                            {routing.buses.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Envía a:
                          <select
                            value={ret.destinationNodeId}
                            onChange={(e) => {
                              const next = cloneRouting();
                              const target = next.returns.find((r) => r.id === ret.id);
                              if (target) target.destinationNodeId = e.target.value;
                              onChangeRouting(next);
                            }}
                            className="mt-1 w-full px-2 py-1 text-xs bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                          >
                            <option value="master-bus">Bus Master L/R</option>
                            {routing.buses
                              .filter(
                                (b) =>
                                  b.id !== ret.sourceBusId &&
                                  (b.category === 'subgroup' ||
                                    b.category === 'auxiliary' ||
                                    b.category === 'fx') &&
                                  !wouldCreateRoutingCycle(routing, ret.id, b.id)
                              )
                              .map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.label}
                                </option>
                              ))}
                          </select>
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-[11px] font-mono text-stone-300">
                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between">
                            <span>Volumen</span>
                            <span className="tabular-nums text-amber-300">
                              {Math.round(ret.volume * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.02}
                            value={ret.volume}
                            onChange={(e) =>
                              handlePatchReturn(ret.id, { volume: Number(e.target.value) })
                            }
                            className="accent-amber-500 cursor-pointer"
                          />
                        </label>

                        <label className="flex flex-col gap-1">
                          <div className="flex justify-between">
                            <span>Panorama</span>
                            <span className="tabular-nums text-amber-300">
                              {Math.abs(ret.pan) < 0.04
                                ? 'C'
                                : ret.pan < 0
                                ? `L${Math.round(-ret.pan * 10)}`
                                : `R${Math.round(ret.pan * 10)}`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-1}
                            max={1}
                            step={0.05}
                            value={ret.pan}
                            onChange={(e) =>
                              handlePatchReturn(ret.id, { pan: Number(e.target.value) })
                            }
                            className="accent-amber-500 cursor-pointer"
                          />
                        </label>
                      </div>

                      <div className="pt-2 border-t border-white/10 flex flex-col gap-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-mono text-stone-400">
                            Inserciones propias del Retorno
                          </span>
                          <select
                            aria-label={`Insertar procesador en ${ret.label}`}
                            value=""
                            onChange={(e) => {
                              if (!e.target.value) return;
                              handleAddProcessorToTargetList(
                                'return',
                                ret.id,
                                e.target.value as UniversalProcessorType
                              );
                            }}
                            className="px-2 py-1 text-[11px] font-mono bg-[#0b0d11] text-amber-300 border border-amber-500/40 rounded-[2px]"
                          >
                            <option value="">+ Añadir FX al Retorno</option>
                            {catalog
                              .filter((p) => p.type !== 'bypass')
                              .map((p) => (
                                <option key={p.type} value={p.type}>
                                  {p.name}
                                </option>
                              ))}
                          </select>
                        </div>

                        {retSlots.map((slot, idx) =>
                          renderSlotEditor(
                            slot,
                            idx,
                            retSlots.length,
                            () => handleReorderTargetList('return', ret.id, idx, -1),
                            () => handleReorderTargetList('return', ret.id, idx, 1),
                            () => {
                              const next = cloneRouting();
                              const target = next.returns.find((r) => r.id === ret.id);
                              if (target) {
                                target.insertSlotIds = target.insertSlotIds.filter(
                                  (id) => id !== slot.id
                                );
                              }
                              cleanupOrphanSlots(next, slot.id);
                              onChangeRouting(next);
                            }
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'master' && (
            <div className="flex flex-col gap-4">
              {/* Master Input & Output Stereo Telemetry Meters */}
              <div className="p-4 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                  <div>
                    <h3 className="text-sm font-display font-bold text-stone-100">
                      Medidores Estéreo del Bus Master (Entrada vs Salida)
                    </h3>
                    <p className="text-[11px] font-mono text-stone-400">
                      Preservación de imagen estéreo L/R en cadena de masterización y protección anti-clipping.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Entrada Master L/R */}
                  <div className="p-3 rounded-[3px] bg-[#0e1014] border border-white/10 flex flex-col gap-2">
                    <span className="text-[11px] font-mono font-bold text-stone-300">
                      ENTRADA CADENA MASTER (PRE-INSERTS)
                    </span>
                    {[
                      { ch: 'L', val: telemetry?.masterInputLevelL ?? 0 },
                      { ch: 'R', val: telemetry?.masterInputLevelR ?? 0 },
                    ].map((row) => (
                      <div key={row.ch} className="flex items-center gap-2 text-[11px] font-mono">
                        <span className="w-4 text-stone-400">{row.ch}</span>
                        <div className="flex-1 h-2.5 bg-[#1b1e26] rounded-[1px] overflow-hidden border border-white/5">
                          <div
                            className={`h-full transition-[width] duration-75 ${
                              row.val > 1.05 ? 'bg-red-500' : 'bg-sky-400'
                            }`}
                            style={{ width: `${levelToMeterPct(row.val)}%` }}
                          />
                        </div>
                        <span className="w-16 text-right tabular-nums text-stone-300">
                          {formatVuDb(row.val)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Salida Master L/R */}
                  <div className="p-3 rounded-[3px] bg-[#0e1014] border border-white/10 flex flex-col gap-2">
                    <span className="text-[11px] font-mono font-bold text-amber-300">
                      SALIDA MASTER L/R (POST-CADENA / MIXDOWN)
                    </span>
                    {[
                      { ch: 'L', val: telemetry?.masterLevelL ?? 0 },
                      { ch: 'R', val: telemetry?.masterLevelR ?? 0 },
                    ].map((row) => (
                      <div key={row.ch} className="flex items-center gap-2 text-[11px] font-mono">
                        <span className="w-4 text-stone-400">{row.ch}</span>
                        <div className="flex-1 h-2.5 bg-[#1b1e26] rounded-[1px] overflow-hidden border border-white/5">
                          <div
                            className={`h-full transition-[width] duration-75 ${
                              row.val > 1.05 ? 'bg-red-500' : 'bg-amber-400'
                            }`}
                            style={{ width: `${levelToMeterPct(row.val)}%` }}
                          />
                        </div>
                        <span className="w-16 text-right tabular-nums text-amber-200">
                          {formatVuDb(row.val)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Master Serial Insert Chain */}
              <div className="p-4 rounded-[3px] bg-[#121419] border border-white/10 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/10">
                  <div>
                    <h3 className="text-sm font-display font-bold text-stone-100">
                      Cadena de Inserciones del Bus Master (Estéreo)
                    </h3>
                    <p className="text-xs font-mono text-stone-400 mt-0.5">
                      Acceso completo al catálogo universal: EQ, Compresión, Limitación, Saturación, Modulación, Delay, Reverb y futuros plugins.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleInsertChainBypass('master:master-bus')}
                      className={`px-2.5 py-1.5 text-[11px] font-mono font-bold rounded-[2px] border cursor-pointer whitespace-nowrap ${
                        masterConn?.chainBypassed
                          ? 'bg-[#262a33] border-white/15 text-stone-400'
                          : 'bg-emerald-600/25 border-emerald-500/50 text-emerald-300'
                      }`}
                    >
                      {masterConn?.chainBypassed ? 'CADENA MASTER BYPASSED' : 'CADENA MASTER ACTIVA'}
                    </button>

                    <select
                      aria-label="Añadir procesador al Bus Master"
                      value={masterAddProcType}
                      onChange={(e) => setMasterAddProcType(e.target.value)}
                      className="px-2 py-1.5 text-xs font-mono bg-[#0b0d11] text-stone-100 border border-white/15 rounded-[2px]"
                    >
                      {catalog
                        .filter((p) => p.type !== 'bypass')
                        .map((p) => (
                          <option key={p.type} value={p.type}>
                            + {p.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        handleAddProcessorToInsertPoint('master:master-bus', masterAddProcType)
                      }
                      className="px-3 py-1.5 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 whitespace-nowrap cursor-pointer"
                    >
                      Insertar en Master
                    </button>
                  </div>
                </div>

                {masterSlots.length === 0 ? (
                  <p className="text-xs font-mono text-stone-400 py-3">
                    Sin procesadores en el Master. Seleccioná cualquier procesador arriba para añadirlo en serie.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {masterSlots.map((slot, idx) =>
                      renderSlotEditor(
                        slot,
                        idx,
                        masterSlots.length,
                        () => handleReorderInsertPointSlot('master:master-bus', idx, -1),
                        () => handleReorderInsertPointSlot('master:master-bus', idx, 1),
                        () => handleRemoveSlotFromInsertPoint('master:master-bus', slot.id)
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
