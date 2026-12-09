export interface StereoSamplePair {
  left: number;
  right: number;
}

export interface ProcessorParamSpec {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly unit: string;
}

export interface UniversalProcessorDescriptor {
  readonly type: string;
  readonly name: string;
  readonly category: 'utility' | 'eq' | 'dynamics' | 'saturation' | 'time' | 'modulation';
  readonly description: string;
  readonly stereoCapable: boolean;
  readonly defaultLatencySamples?: number;
  readonly params: readonly ProcessorParamSpec[];
}

/**
 * Machine-independent & Routing-independent DSP Processor contract.
 * Adding new processors requires registering them here without modifying routing architecture.
 */
export interface DspProcessorInstance {
  readonly sampleRate: number;
  getType(): string;
  getLatencySamples(): number;
  configure(
    type: string,
    params?: Record<string, number>,
    bypassed?: boolean,
    immediate?: boolean
  ): void;
  reset(): void;
  processStereo(inL: number, inR: number, out: StereoSamplePair): void;
}

export interface ProcessorPluginDefinition {
  readonly descriptor: UniversalProcessorDescriptor;
  readonly createInstance: (
    sampleRate: number,
    params?: Record<string, number>
  ) => DspProcessorInstance;
}

export class DspProcessorRegistry {
  private readonly plugins = new Map<string, ProcessorPluginDefinition>();
  private readonly orderedTypes: string[] = [];

  public register(plugin: ProcessorPluginDefinition): void {
    const typeId = plugin.descriptor.type;
    if (!this.plugins.has(typeId)) {
      this.orderedTypes.push(typeId);
    }
    this.plugins.set(typeId, plugin);
  }

  public has(typeId: string): boolean {
    return this.plugins.has(typeId);
  }

  public listDescriptors(): readonly UniversalProcessorDescriptor[] {
    return this.orderedTypes
      .map((t) => this.plugins.get(t)?.descriptor)
      .filter((d): d is UniversalProcessorDescriptor => Boolean(d));
  }

  public getDescriptor(typeId: string): UniversalProcessorDescriptor {
    return (
      this.plugins.get(typeId)?.descriptor ??
      this.plugins.get('bypass')?.descriptor ?? {
        type: 'bypass',
        name: 'Bypass (Directo)',
        category: 'utility',
        description: 'Paso directo sin alteración de señal.',
        stereoCapable: true,
        params: [],
      }
    );
  }

  public getDefaultParams(typeId: string): Record<string, number> {
    const desc = this.getDescriptor(typeId);
    const out: Record<string, number> = {};
    for (let i = 0; i < desc.params.length; i++) {
      out[desc.params[i].key] = desc.params[i].defaultValue;
    }
    return out;
  }

  public create(
    typeId: string,
    sampleRate: number,
    params?: Record<string, number>
  ): DspProcessorInstance {
    const plugin = this.plugins.get(typeId) ?? this.plugins.get('bypass');
    if (!plugin) {
      throw new Error(`No DSP processor plugin registered for "${typeId}".`);
    }
    return plugin.createInstance(sampleRate, params);
  }
}

export const universalProcessorRegistry = new DspProcessorRegistry();
