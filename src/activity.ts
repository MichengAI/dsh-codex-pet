/** 适配 DSH 0.2.0 起的公共快照：当前会话看 retainedBy.mainView，完成看 sessionStatus。 */
export interface Store<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }
export interface SessionRetainBy { mainView?: number }
/**
 * 宿主的会话来源标记（`SessionSummary.origin`）。子代理挂在父会话目录、旁路会话从源会话右侧边栏打开，
 * 只有 `rewind`（撤回消息后接替源会话的回退子会话）与无标记的普通会话一样出现在侧栏、可独立交互。
 */
export type SessionOrigin = 'subagent' | 'side' | 'rewind';
interface Summary { id: string; origin?: SessionOrigin; displayTitle?: string; title?: string; running: boolean; updatedAt?: number; pendingInteraction?: unknown; retainedBy?: SessionRetainBy }
export interface SessionList { ids: readonly string[]; byId: Record<string, Summary> }
export interface SessionSnapshot { running: boolean; lastAgentError: string | null; promptError?: { error?: { message?: string } } | null }
export interface EventWindow { revision: number; change: { kind: string; entries: readonly { type: string; event: { type: string; data?: { reason?: { kind: string } } } }[] } }
export interface SessionStatusRow { running?: boolean; pendingInteraction?: unknown; completionUnread?: boolean }
export interface Sessions {
  list: Store<SessionList>;
  binding(id: string): {
    session: Store<SessionSnapshot> & {
      cancel?(): Promise<{ ok: boolean; error?: { message?: string } }>;
      prompt?(content: { type: 'text'; text: string }[], mode: 'queue'): Promise<{ ok: boolean; error?: { message?: string } }>;
    };
    eventSource?: Store<EventWindow>;
  } | undefined;
  open?(id: string): unknown;
  using?(
    id: string,
    options: { source: string },
    operation: (reference: { ready: Promise<unknown>; binding: { session: { prompt(content: { type: 'text'; text: string }[], mode: 'queue'): Promise<{ ok: boolean; error?: { message?: string } }> } } }) => unknown,
  ): Promise<unknown>;
  retain?(id: string, options: { source: string }): {
    binding: NonNullable<ReturnType<Sessions['binding']>>;
    ready: Promise<unknown>;
    release(): void;
  };
  create?(options?: { cwd?: string }): Promise<string>;
  status?: Store<ReadonlyMap<string, SessionStatusRow>>;
  /** 宠物内部能力：释放本插件为某个会话建立的 retain（owner 区分用途），宿主对象没有这个方法。 */
  releaseBinding?(id: string, owner?: string): void;
  /** 宠物内部能力：清理已离开目录的 retain，一轮一次。 */
  sweepBindings?(): void;
}
export type PendingStore = Store<ReadonlyMap<string, { readonly kind?: unknown; readonly key?: string; answer?: (value: unknown) => Promise<void> }>>;

/** 主视图是 retainedBy.mainView 大于 0 的会话。0.2.0 起目录没有 current。 */
export function selectedSessionId(list: SessionList): string | undefined {
  for (const id of list.ids) if ((list.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id;
}
