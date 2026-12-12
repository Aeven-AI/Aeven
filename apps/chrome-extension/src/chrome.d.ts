/**
 * The Chrome extension APIs this extension uses, declared for exactly the calls
 * it makes; the full `@types/chrome` surface is not a dependency.
 */
declare namespace chrome {
  export namespace runtime {
    interface MessageSender { tab?: tabs.Tab; origin?: string; url?: string }
    interface Port {
      postMessage(message: unknown): void
      disconnect(): void
      readonly sender?: MessageSender
      readonly onMessage: { addListener(callback: (message: unknown) => void): void }
      readonly onDisconnect: { addListener(callback: () => void): void }
    }
    function sendMessage(message: unknown): Promise<unknown>
    const onMessage: { addListener(callback: (message: unknown, sender: MessageSender) => void): void }
    const onConnectExternal: { addListener(callback: (port: Port) => void): void }
    function connectNative(application: string): Port
    function getManifest(): { version: string }
    function getURL(path: string): string
    const lastError: { message?: string } | undefined
    const onStartup: { addListener(callback: () => void): void }
    function getContexts(filter: { contextTypes: 'OFFSCREEN_DOCUMENT'[] }): Promise<unknown[]>
    const onInstalled: { addListener(callback: () => void): void }
  }
  export namespace tabs {
    interface Tab { id?: number; windowId: number; url?: string; title?: string; groupId: number }
    function create(properties: { url?: string; active?: boolean }): Promise<Tab>
    function get(tabId: number): Promise<Tab>
    function remove(tabId: number): Promise<void>
    function update(tabId: number, properties: { active?: boolean }): Promise<Tab | undefined>
    function group(options: { tabIds: number | number[]; groupId?: number }): Promise<number>
    interface TabChange { url?: string; title?: string; status?: string }
    const onUpdated: { addListener(callback: (tabId: number, change: TabChange, tab: Tab) => void): void }
    const onRemoved: { addListener(callback: (tabId: number) => void): void }
  }
  export namespace tabGroups {
    interface TabGroup { id: number; title?: string; windowId: number }
    function query(query: { title?: string; windowId?: number }): Promise<TabGroup[]>
    function get(groupId: number): Promise<TabGroup>
    function update(groupId: number, properties: { title?: string; color?: string; collapsed?: boolean }): Promise<TabGroup>
  }
  // `debugger` is a reserved word, so the namespace is declared under another name and exported as it.
  export namespace _debugger {
    interface Debuggee { tabId?: number }
    function attach(target: Debuggee, requiredVersion: string): Promise<void>
    function detach(target: Debuggee): Promise<void>
    function sendCommand(target: Debuggee, method: string, commandParams?: object): Promise<unknown>
    type EventListener = (source: Debuggee, method: string, params?: unknown) => void
    const onEvent: { addListener(callback: EventListener): void; removeListener(callback: EventListener): void }
    const onDetach: { addListener(callback: (source: Debuggee, reason: string) => void): void }
  }
  export { _debugger as debugger }
  export namespace history {
    interface HistoryItem { url?: string; title?: string; lastVisitTime?: number; visitCount?: number }
    function search(query: { text: string; startTime?: number; maxResults?: number }): Promise<HistoryItem[]>
    function deleteUrl(details: { url: string }): Promise<void>
  }
  export namespace bookmarks {
    interface BookmarkTreeNode { url?: string; title: string; dateAdded?: number }
    function search(query: string): Promise<BookmarkTreeNode[]>
    function getRecent(numberOfItems: number): Promise<BookmarkTreeNode[]>
  }
  export namespace storage {
    const session: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }
    const local: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> }
  }
  export namespace management {
    function getSelf(): Promise<{ installType: 'admin' | 'development' | 'normal' | 'sideload' | 'other' }>
  }
  export namespace windows {
    function update(windowId: number, properties: { focused?: boolean }): Promise<unknown>
  }
  export namespace notifications {
    function create(id: string, options: { type: 'basic'; iconUrl: string; title: string; message: string }): Promise<string>
    function clear(id: string): Promise<boolean>
    const onClicked: { addListener(callback: (id: string) => void): void }
  }
  export namespace offscreen {
    function createDocument(parameters: { url: string; reasons: 'MATCH_MEDIA'[]; justification: string }): Promise<void>
  }
  export namespace action {
    function setIcon(details: { path: Record<string, string> }): Promise<void>
  }
  export namespace i18n {
    function getUILanguage(): string
  }
  export namespace alarms {
    function create(name: string, info: { periodInMinutes: number }): void
    const onAlarm: { addListener(callback: (alarm: { name: string }) => void): void }
  }
}
