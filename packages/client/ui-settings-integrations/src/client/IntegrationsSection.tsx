/** Personal skill import and connector account management. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountIntegrationsView, CatalogPackInstall, ConnectorAuthorization, ConnectorCreateRequest, ConnectorId, ConnectorProvider, SalesforceAuthorizationRequest, ShopifyAuthorizationRequest, GhostConnectionRequest, AzureDevOpsAuthorizationRequest, OracleAuthorizationRequest, EmailConnectionRequest, EmailConnectionResult, EmailConnectionUpdate, SkillCatalogView, SkillReferenceImport, SkillUploadFile, SystemSkillView, WhatsAppPairingView, WhatsAppPhoneCodeView } from '@aeven/api-remotes/client'
import { Button, LoadingBlock, SectionHeader, MarkdownText, Menu, Modal, Spinner, Switch, Tabs, IconWarningOutline16, IconChevronLeftOutline14, IconChevronRightOutline14, IconCloseOutline16, IconLucideSettings2, useChangesWhileShown } from '@aeven/client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import css from './IntegrationsSection.module.css'
import { CONNECTOR_CATEGORIES, connectorCategory, connectorRank, type ConnectorCategory } from './connector-categories.ts'
import { connectorIcons } from './connector-icons.ts'
import type { TelegramPairingOperations } from './connector-page.ts'
import { DiscordAccounts } from './DiscordAccounts.tsx'
import { EmailAccounts } from './EmailAccounts.tsx'
import { TelegramAccounts } from './TelegramAccounts.tsx'
import { WhatsAppAccounts } from './WhatsAppAccounts.tsx'

/**
 * Title order for a skills list, by the name the row shows: the upstream title when a
 * catalog entry carries one, the install name otherwise. Case and accents do not
 * reorder a list a reader scans alphabetically.
 */
function byTitle(left: { name: string; displayName?: string }, right: { name: string; displayName?: string }): number {
  return (left.displayName ?? left.name).localeCompare(right.displayName ?? right.name, undefined, { sensitivity: 'base' })
}

/** Address prefix that marks a catalog or connector category page, so Back returns to the index. */
const CATEGORY_DETAIL_PREFIX = 'category:'

/** Connectors a category lists on the Connectors index before its View all link; connected ones always show. */
const CATEGORY_PREVIEW = 6

/** Coding agents whose installed skills the import popup offers, in the order it groups them. */
const AGENTS = ['codex', 'claude'] as const

/**
 * Display name for a catalog category: every hyphen-separated word capitalized.
 * @param name - catalog category directory name, such as `reverse-engineering`.
 * @returns the label a reader sees, such as `Reverse Engineering`.
 */
function categoryLabel(name: string): string {
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/** Browser callbacks bound to the authenticated account Remote. */
export interface IntegrationsSectionInjected extends TelegramPairingOperations {
  hooks: { changes: HostObservable<number> }
  page: 'skills' | 'connectors'
  /** How the Connectors page lists providers: by category with previews, or every provider in one A–Z list. */
  view: 'category' | 'all'
  list: () => Promise<AccountIntegrationsView>
  /**
   * The list this page read the last time it was mounted, so a revisit paints
   * it before the re-read lands.
   * @returns that list, or undefined when the page has not settled one yet.
   */
  cachedList: () => AccountIntegrationsView | undefined
  /**
   * The skill catalog this release ships, read from disk on the Host.
   * @returns the catalogued skills and their categories, or undefined when the deployment ships none.
   */
  catalog: () => Promise<SkillCatalogView | undefined>
  /**
   * Read one catalogued skill's instructions, for its page before install.
   * @param name - catalogued skill name.
   * @returns the instruction body, or undefined when the catalog does not carry that skill.
   */
  catalogSkillContent: (name: string) => Promise<string | undefined>
  /**
   * Install one catalogued skill into the account's library.
   * @param name - catalogued skill name.
   */
  installCatalogSkill: (name: string) => Promise<void>
  /**
   * Install every catalogued skill of one pack into the account's library.
   * @param pack - pack name the catalog rows carry.
   * @returns the members stored, those a built-in skill owns, and those the import refused.
   */
  installCatalogPack: (pack: string) => Promise<CatalogPackInstall>
  importSkill: (files: SkillUploadFile[]) => Promise<SkillReferenceImport>
  /**
   * Add every skill a GitHub repository or npm package carries.
   * @param reference - GitHub URL, npm URL, `npm:<package>`, or a package name.
   * @returns the names added, and the ones a built-in skill owns.
   */
  importSkillReference: (reference: string) => Promise<SkillReferenceImport>
  /**
   * List the skills Claude Code and Codex installed on this computer.
   * @returns those skills, in agent and name order.
   */
  systemSkills: () => Promise<SystemSkillView[]>
  /**
   * Add one skill another coding agent keeps on this computer.
   * @param id - handle `systemSkills` reported for that skill.
   * @returns the name added, or the built-in skill that owns it.
   */
  installSystemSkill: (id: string) => Promise<SkillReferenceImport>
  setSkillEnabled: (name: string, enabled: boolean) => Promise<void>
  /** Set whether a model may invoke one library skill on its own. */
  setSkillModelInvocable: (name: string, modelInvocable: boolean) => Promise<void>
  /** Retry the tool install a skill's engine needs, after that install failed. */
  retryReverseEngineering: () => Promise<void>
  removeSkill: (name: string) => Promise<void>
  connect: (request: ConnectorCreateRequest) => Promise<ConnectorId>
  connectEmail: (request: EmailConnectionRequest) => Promise<EmailConnectionResult>
  updateEmail: (id: ConnectorId, request: EmailConnectionUpdate) => Promise<EmailConnectionResult>
  authorize: (provider: ConnectorProvider) => Promise<ConnectorAuthorization>
  authorizeSalesforce: (request: SalesforceAuthorizationRequest) => Promise<ConnectorAuthorization>
  authorizeShopify: (request: ShopifyAuthorizationRequest) => Promise<ConnectorAuthorization>
  connectGhost: (request: GhostConnectionRequest) => Promise<ConnectorId>
  authorizeAzureDevOps: (request: AzureDevOpsAuthorizationRequest) => Promise<ConnectorAuthorization>
  authorizeOracle: (request: OracleAuthorizationRequest) => Promise<ConnectorAuthorization>
  setConnectorEnabled: (id: ConnectorId, enabled: boolean) => Promise<void>
  disconnect: (id: ConnectorId) => Promise<void>
  startWhatsAppPairing: () => Promise<WhatsAppPairingView>
  whatsAppPairing: (id: ConnectorId) => Promise<WhatsAppPairingView>
  cancelWhatsAppPairing: (id: ConnectorId) => Promise<void>
  whatsAppPhoneCode: (id: ConnectorId, phone: string) => Promise<WhatsAppPhoneCodeView>
}

/** Settings slot props with locale and account operations. */
export type IntegrationsSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.integrations'> & InjectFace<IntegrationsSectionInjected>

type Connection = AccountIntegrationsView['connectors'][number]
type Provider = AccountIntegrationsView['providers'][number]

/** Marks drawn in a single dark color, which the black badge shows inverted. */
const MONOCHROME_ICONS: ReadonlySet<string> = new Set(['github', 'email', 'notion', 'vercel', 'aws', 'squarespace'])

/** Read one uploaded file as browser-safe base64. */
function upload(file: File): Promise<SkillUploadFile> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => { reject(new Error('skill file could not be read')) }
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') { reject(new Error('skill file could not be read')); return }
      resolve({ path: file.name, base64: result.slice(result.indexOf(',') + 1) })
    }
    reader.readAsDataURL(file)
  })
}

/**
 * The scrolling ancestor a section scrolls inside. The settings panel owns that
 * container, so the section only ever reaches it through its own root.
 * @param node - the section's root element.
 * @returns the nearest scrolling ancestor, or undefined when there is none.
 */
function scrollContainer(node: HTMLElement | null): HTMLElement | undefined {
  for (let current = node?.parentElement ?? null; current !== null; current = current.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(current).overflowY) && current.scrollHeight > current.clientHeight) return current
  }
  return undefined
}

/**
 * Render the caller's skills or connectors and their management actions.
 * @param props - localized account operations and selected page.
 * @returns the Settings page.
 */
/** A skill's name as a person reads it: `reverse-engineering` shows as "Reverse engineering". */
function humanSkillName(name: string): string {
  const spaced = name.replace(/[-_]+/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** Follow the reader's returns to this window. */
function onWindowFocus(listener: () => void): () => void {
  window.addEventListener('focus', listener)
  return () => { window.removeEventListener('focus', listener) }
}

export function IntegrationsSection(props: IntegrationsSectionProps) {
  const { page, t, list } = props
  // A hidden page keeps the list it read: changes reach it, as one read, when it shows again.
  const answered = useRef<number>()
  const changes = props.useChanges(value => props.shown ? value : answered.current ?? value)
  answered.current = changes
  const requestVersion = useRef(0)
  const [snapshot, setSnapshot] = useState<AccountIntegrationsView | undefined>(() => props.cachedList())
  // The address owns which skill or connector page is open, so a page can be linked and Back returns to the list.
  const selectedSkillId = page === 'skills' ? props.detail : undefined
  const selectedConnector = page === 'connectors' ? props.detail : undefined
  /** Connector skill whose instructions are open in a popup on the connector page. */
  const [connectorSkillId, setConnectorSkillId] = useState<string>()
  const [query, setQuery] = useState('')
  /** What the Connectors list is filtered by: a provider's name, description, or connected account names. */
  const [connectorQuery, setConnectorQuery] = useState('')
  /** Which half of the Skills page is showing; nothing installed yet means the catalog. */
  const [mode, setMode] = useState<'library' | 'catalog'>('library')
  const [chosenMode, setChosenMode] = useState(false)
  /** The shipped catalog: undefined while unread, null when this deployment ships none. */
  const [catalog, setCatalog] = useState<SkillCatalogView | null>()
  const [catalogQuery, setCatalogQuery] = useState('')
  /** How the catalog is laid out: the category index, or one list of every skill. Both read in title order. */
  const [view, setView] = useState<'all' | 'category'>('category')
  /** Category carried by the page address, or undefined while the index itself shows. */
  const selectedCategory = selectedSkillId?.startsWith(CATEGORY_DETAIL_PREFIX)
    ? selectedSkillId.slice(CATEGORY_DETAIL_PREFIX.length)
    : undefined
  const [optionsOpen, setOptionsOpen] = useState(false)
  /** Members the last pack install could not store, named until the next pack action. */
  const [packFailures, setPackFailures] = useState<readonly string[]>([])
  /** Whether the import popup is open, what the reader typed into it, and what the last import did. */
  const [importOpen, setImportOpen] = useState(false)
  const [reference, setReference] = useState('')
  const [importResult, setImportResult] = useState<SkillReferenceImport>()
  /** Skills Claude Code and Codex keep on this computer; undefined until the popup reads them. */
  const [agentSkills, setAgentSkills] = useState<SystemSkillView[]>()
  const [agentSkillsFailed, setAgentSkillsFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [failed, setFailed] = useState(false)
  const [form, setForm] = useState<'mcp' | 'github'>()
  /** The Salesforce org form: open, and the External Client App values typed into it; the secret is never echoed back. */
  const [salesforceForm, setSalesforceForm] = useState(false)
  const [salesforceDomain, setSalesforceDomain] = useState('')
  const [salesforceClientId, setSalesforceClientId] = useState('')
  const [salesforceSecret, setSalesforceSecret] = useState('')
  /** The Shopify store form: open, and the store typed into it. */
  const [shopifyForm, setShopifyForm] = useState(false)
  const [shopifyShop, setShopifyShop] = useState('')
  /** The Ghost site form: open, and the site and Admin API key typed into it; the key is never echoed back. */
  const [ghostForm, setGhostForm] = useState(false)
  const [ghostUrl, setGhostUrl] = useState('')
  const [ghostKey, setGhostKey] = useState('')
  /** The Azure DevOps form: open, and the organization typed into it. */
  const [azureDevOpsForm, setAzureDevOpsForm] = useState(false)
  const [azureDevOpsOrganization, setAzureDevOpsOrganization] = useState('')
  /** The Oracle Cloud form: open, and the server and Identity Domain application typed into it; the secret is never echoed back. */
  const [oracleForm, setOracleForm] = useState(false)
  const [oracleServer, setOracleServer] = useState('')
  const [oracleDomain, setOracleDomain] = useState('')
  const [oracleClientId, setOracleClientId] = useState('')
  const [oracleSecret, setOracleSecret] = useState('')
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [consent, setConsent] = useState<string>()
  /** Reason the analysis runtime reported, shown once in a popup next to the switch that cannot move. */
  const [setupFailure, setSetupFailure] = useState<string>()
  const [pendingProvider, setPendingProvider] = useState<ConnectorProvider>()
  /** Set when turning Email or WhatsApp on opened its page, so adding an account starts right away. */
  const [addRequested, setAddRequested] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const sectionTop = useRef<HTMLDivElement>(null)
  const consentCard = useRef<HTMLDivElement>(null)
  /** Where the list sat when a detail took its place, so Back returns the reader to it. */
  const listOffset = useRef<number>()
  useEffect(() => { if (selectedConnector === undefined) { setConnectorSkillId(undefined); setForm(undefined); setToken(''); setAddRequested(false) } }, [selectedConnector])
  // A detail reads from its top; closing it puts the list back where the reader left it.
  useEffect(() => {
    if (selectedSkillId !== undefined || selectedConnector !== undefined) { sectionTop.current?.scrollIntoView({ block: 'start' }); return }
    const container = scrollContainer(sectionTop.current)
    if (container !== undefined && listOffset.current !== undefined) container.scrollTop = listOffset.current
  }, [selectedSkillId, selectedConnector])
  // A blocked popup falls back to the in-page consent link, which sits below the provider grid.
  useEffect(() => { if (consent !== undefined) consentCard.current?.scrollIntoView({ block: 'nearest' }) }, [consent])
  const [refreshes, setRefreshes] = useState(0)
  const refreshList = useCallback(() => { setRefreshes(count => count + 1) }, [])
  useEffect(() => {
    let active = true
    const refresh = (): void => {
      const version = ++requestVersion.current
      setFailed(false)
      void list().then((value) => {
        if (active && version === requestVersion.current) setSnapshot(value)
      }, () => {
        if (active && version === requestVersion.current) setFailed(true)
      })
    }
    refresh()
    return () => { active = false }
  }, [list, changes, refreshes])
  // A sign-in or an authorization finished in another window shows on the return from it.
  useChangesWhileShown(props.shown, onWindowFocus, refreshList)
  useEffect(() => {
    if (pendingProvider === undefined) return
    const connectors = snapshot?.connectors ?? []
    const providers = snapshot?.providers ?? []
    const signedIn = connectors.some(connector => connector.provider === pendingProvider && connector.connected)
    const failed = providers.some(provider => provider.provider === pendingProvider && provider.authorizationFailure !== undefined)
    if (!signedIn && !failed) return
    setConsent(undefined)
    setPendingProvider(undefined)
  }, [snapshot, pendingProvider])
  // An account with nothing installed yet opens on the catalog, which is where a skill comes from.
  useEffect(() => {
    if (!chosenMode && snapshot !== undefined && snapshot.skills.length === 0) setMode('catalog')
  }, [chosenMode, snapshot])
  // The open skill page belongs to the library when it is installed, and otherwise to the catalog,
  // whose own list also loads here: an address can open a catalogued skill that the library does not hold.
  const selectedSkill = snapshot?.skills.find(skill => skill.id === selectedSkillId)
  const catalogSkill = selectedSkill !== undefined || selectedCategory !== undefined
    ? undefined
    : catalog?.skills.find(skill => skill.name === selectedSkillId)
  const readingCatalog = mode === 'catalog' || (selectedSkillId !== undefined && selectedSkill === undefined)
  const [preview, setPreview] = useState<{ name: string; text: string }>()
  useEffect(() => {
    if (page !== 'skills' || catalog !== undefined || !readingCatalog) return
    let active = true
    const read = props.catalog()
    void read.then((value) => { if (active) setCatalog(value ?? null) }, () => { if (active) setCatalog(null) })
    return () => { active = false }
  }, [page, readingCatalog, catalog, props])
  // A catalogued skill's page renders instructions the listing does not carry, so they are read on demand.
  useEffect(() => {
    if (catalogSkill === undefined || preview?.name === catalogSkill.name) return
    let active = true
    const name = catalogSkill.name
    void props.catalogSkillContent(name).then((text) => { if (active) setPreview({ name, text: text ?? '' }) }, () => { if (active) setPreview({ name, text: '' }) })
    return () => { active = false }
  }, [catalogSkill, preview, props])
  // A catalogued skill's page belongs to the catalog list, so Back returns there.
  useEffect(() => { if (catalogSkill !== undefined && mode !== 'catalog') setMode('catalog') }, [catalogSkill, mode])
  // The popup reads the other agents' skills when it opens, and only once per opening.
  useEffect(() => {
    if (!importOpen || agentSkills !== undefined) return
    let active = true
    void props.systemSkills().then(
      (value) => { if (active) setAgentSkills(value) },
      () => { if (active) { setAgentSkills([]); setAgentSkillsFailed(true) } },
    )
    return () => { active = false }
  }, [importOpen, agentSkills, props])
  const run = async (operation: () => Promise<unknown>): Promise<void> => {
    ++requestVersion.current
    setBusy(true)
    setFailed(false)
    try {
      await operation()
      const version = ++requestVersion.current
      const value = await list()
      if (version === requestVersion.current) setSnapshot(value)
    } catch {
      // Wire failures are shown with locale-owned copy; submitted credentials are never echoed.
      setFailed(true)
    } finally { setBusy(false) }
  }
  const openForm = (provider: 'mcp' | 'github'): void => {
    setForm(provider)
    setName(provider === 'github' ? t('github') : '')
    setUrl(provider === 'github' ? 'https://api.githubcopilot.com/mcp/' : '')
    setToken('')
  }
  /**
   * Open a skill's or connector's page, remembering the list's scroll offset first.
   * @param detail - the skill name or provider id whose page opens.
   */
  const openDetail = (detail: string): void => {
    listOffset.current = scrollContainer(sectionTop.current)?.scrollTop
    props.showDetail(detail)
  }
  /**
   * Open provider consent through the desktop bridge or a browser tab created during the click.
   * @param provider - provider whose registered application starts the consent flow.
   * @param begin - the call that starts the consent; Salesforce passes the org's own application with it.
   */
  const startSignIn = (
    provider: ConnectorProvider, begin: () => Promise<ConnectorAuthorization> = () => props.authorize(provider),
  ): void => {
    const desktop = (window as Window & { avnDesktop?: { browser?: { openExternal: (url: string) => Promise<void> } } }).avnDesktop?.browser
    const popup = desktop === undefined ? window.open('about:blank', '_blank') : null
    if (popup !== null) popup.opener = null
    setSigningIn(true)
    setConsent(undefined)
    setPendingProvider(provider)
    void run(async () => {
      try {
        const { url } = await begin()
        if (desktop !== undefined) await desktop.openExternal(url)
        else if (popup !== null) popup.location.href = url
        setConsent(url)
      } catch (error) {
        popup?.close()
        throw error
      }
    }).finally(() => { setSigningIn(false) })
  }

  const providerDetail = snapshot?.providers.find(provider => provider.provider === selectedConnector)
  const connectorSkill = providerDetail?.skills.find(skill => skill.id === connectorSkillId)
  const matchingSkills = (snapshot?.skills ?? [])
    .filter(skill => `${skill.name} ${skill.description}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(byTitle)
  /** Whether the catalog search field admits one skill. */
  const catalogMatches = (skill: SkillCatalogView['skills'][number]): boolean => {
    const needle = catalogQuery.trim().toLowerCase()
    return needle === '' || `${skill.name} ${skill.displayName} ${skill.description} ${skill.keywords.join(' ')}`.toLowerCase().includes(needle)
  }
  /** Catalog rows of one category, in title order and narrowed by the search field. */
  const catalogRows = (category: string): SkillCatalogView['skills'] =>
    (catalog?.skills ?? [])
      .filter(skill => skill.category === category && catalogMatches(skill))
      .sort(byTitle)
  const installedNames = new Set(snapshot?.skills.map(skill => skill.name) ?? [])
  /** Every catalogued skill the search field admits, in title order — the default display. */
  const allRows = (catalog?.skills ?? [])
    .filter(catalogMatches)
    .sort(byTitle)
  /** Every category the catalog ships, with how many skills it holds, in name order. */
  const catalogCategories = [...(catalog?.skills ?? [])
    .reduce((counts, skill) => counts.set(skill.category, (counts.get(skill.category) ?? 0) + 1), new Map<string, number>())]
    .map(([name, skills]) => ({ name, skills }))
    .sort((left, right) => left.name.localeCompare(right.name))
  const catalogRow = (skill: SkillCatalogView['skills'][number]) => <article key={skill.name} className={css.connectorRow}>
    <button type="button" className={css.connectorOpen} onClick={() => { openDetail(skill.name) }}>
      <span className={css.skillSummary}>
        <strong>{humanSkillName(skill.name)}</strong>
        <span className={css.connectorDescription}>{skill.description}</span>
        <span className={css.meta}>
          {skill.displayName === skill.name ? t('catalogDownloads') : `${skill.displayName} · ${t('catalogDownloads')}`} {skill.downloads.toLocaleString()}
        </span>
        {requiresLine(skill)}
      </span>
    </button>
    <span className={css.switchCell}>{setupSpinner(skill.name)}{setupWarning(skill.name)}{catalogSwitch(skill)}</span>
  </article>
  /** The pack members a skill loads by name, so a single install shows what else it needs. */
  const requiresLine = (skill: SkillCatalogView['skills'][number]) => skill.requires === undefined || skill.requires.length === 0
    ? undefined
    : <span className={css.meta}>{t('catalogRequires')} {skill.requires.map(humanSkillName).join(', ')}</span>
  /** Packs whose members a category lists, each with every member of the pack in catalog order. */
  const catalogPacks = (category: string): { name: string; members: string[] }[] => [...(catalog?.skills ?? [])
    .filter(skill => skill.category === category && skill.pack !== undefined)
    .reduce((packs, skill) => packs.set(skill.pack ?? '', [...packs.get(skill.pack ?? '') ?? [], skill.name]), new Map<string, string[]>())]
    .map(([name, members]) => ({ name, members }))
  /** One switch per pack: on installs every member at once, off removes every member the library holds. */
  const packRow = (pack: { name: string; members: string[] }) => {
    const installed = pack.members.every(name => installedNames.has(name))
    return <div key={pack.name} className={css.connectorRow}>
      <span className={css.skillSummary}>
        <strong>{pack.name} · {t('catalogPack')}</strong>
        <span className={css.connectorDescription}>{t('catalogPackHint')}</span>
        <span className={css.meta}>{pack.members.length} {t('skillsWord')}</span>
      </span>
      <span className={css.switchCell}>{toggle(pack.name, installed, false, () => {
        void run(async () => {
          setPackFailures([])
          if (installed) {
            for (const name of pack.members) await props.removeSkill(name)
          } else {
            setPackFailures((await props.installCatalogPack(pack.name)).failed.map(failure => failure.name))
          }
          refreshList()
        })
      })}</span>
    </div>
  }
  /** Display menu anchored to the toolbar button, matching the composer's own option popups:
   * the list leaves this scrolling pane, and its right edge rests on the trigger's. */
  const displayMenu = <Menu
    open={optionsOpen}
    portal
    align="end"
    onClose={() => { setOptionsOpen(false) }}
    selectedId={view}
    onSelect={(id) => { setView(id === 'category' ? 'category' : 'all'); setOptionsOpen(false) }}
    items={[{ id: 'category', label: t('optionCategory') }, { id: 'all', label: t('optionAll') }]}
    anchor={<button
      type="button" className={css.displayButton} aria-label={t('displayOptions')} title={t('displayOptions')}
      aria-haspopup="menu" aria-expanded={optionsOpen} onClick={() => { setOptionsOpen(open => !open) }}
    ><IconLucideSettings2 className={css.optionIcon} /></button>}
  />

  const install = (name: string): void => { void run(async () => { await props.installCatalogSkill(name); refreshList() }) }
  const uninstall = (name: string): void => { void run(async () => { await props.removeSkill(name); refreshList() }) }
  /** Open the import popup, reading the other agents' skills afresh. */
  const openImport = (): void => {
    setReference('')
    setImportResult(undefined)
    setAgentSkills(undefined)
    setImportOpen(true)
  }
  /** Add every skill a link carries, and keep the link when it added nothing so the reader can correct it. */
  const submitReference = (): void => {
    const text = reference.trim()
    if (text === '') return
    void run(async () => {
      const result = await props.importSkillReference(text)
      setImportResult(result)
      if (result.imported.length > 0) setReference('')
    })
  }
  /** One switch per skill another agent installed: on copies it into this library, off removes that copy. */
  const agentSkillSwitch = (skill: SystemSkillView) => {
    const installed = installedNames.has(skill.name)
    return toggle(skill.name, installed, false, () => {
      void run(async () => {
        if (installed) {
          await props.removeSkill(skill.name)
          setImportResult(undefined)
          return
        }
        setImportResult(await props.installSystemSkill(skill.id))
      })
    })
  }
  /** One switch per catalogued skill: on installs it into the library, off removes it from it. */
  const catalogSwitch = (skill: SkillCatalogView['skills'][number]) => {
    const installed = installedNames.has(skill.name)
    return toggle(skill.name, installed, false, () => { (installed ? uninstall : install)(skill.name) })
  }
  const modeSwitch = <Tabs
    items={[{ id: 'library', label: t('modeLibrary') }, { id: 'catalog', label: t('modeCatalog') }]}
    activeId={mode}
    onSelect={(id) => { setChosenMode(true); setMode(id === 'catalog' ? 'catalog' : 'library') }}
  />
  const connectorIcon = (provider: ConnectorProvider, large = false) => <span className={`${css.connectorBadge} ${large ? css.connectorBadgeLarge : ''}`} aria-hidden="true">
    {connectorIcons[provider] === undefined
      ? <span className={css.connectorMonogram}>{t('mcpMonogram')}</span>
      : <img className={`${css.connectorIcon} ${MONOCHROME_ICONS.has(provider) ? css.connectorIconInverted : ''}`} src={connectorIcons[provider]} alt="" />}
  </span>
  const toggle = (label: string, on: boolean, disabled: boolean, onChange: () => void) => <Switch label={label} checked={on} title={t(on ? 'on' : 'off')} disabled={busy || disabled} onChange={onChange} />
  /** Install progress the Host reports for a skill whose engine is prepared after it is enabled. */
  const setupOf = (name: string) => snapshot?.skills.find(skill => skill.name === name)?.setup
  /** The shared spinner while a skill's engine installs, left of its switch and with no label of its own. */
  const setupSpinner = (name: string) => setupOf(name)?.state === 'installing' ? <Spinner /> : undefined
  /** A failed attempt keeps its reason behind one warning glyph, so the row stays quiet but never hides it. */
  const setupWarning = (name: string) => setupOf(name)?.state === 'failed'
    ? <button type="button" className={css.setupWarning} aria-label={t('setupFailedTitle')} title={t('setupFailedTitle')} onClick={() => { setSetupFailure(setupOf(name)?.detail ?? '') }}>
      <IconWarningOutline16 size={14} />
    </button>
    : undefined
  const skillSwitch = (skill: AccountIntegrationsView['skills'][number]) => toggle(skill.name, skill.enabled, false, () => {
    void run(() => props.setSkillEnabled(skill.name, !skill.enabled))
  })
  /** One switch per provider: on means a signed-in connection is available in conversations; off means disconnected. */
  const stateOf = (provider: Provider) => {
    const connections: readonly Connection[] = snapshot?.connectors.filter(connection => connection.provider === provider.provider) ?? []
    const live = connections.filter(connection => connection.connected)
    // A provider without sign-in configured can still connect through a token form.
    const connectable = live.length > 0 || provider.configured || provider.provider === 'mcp' || provider.provider === 'github'
    // Email is available exactly when the deployment mounts the mail capability; WhatsApp and Telegram when this host
    // has their daemon; Discord when this deployment registered an Aeven Discord application.
    if (provider.provider === 'email' || provider.provider === 'whatsapp' || provider.provider === 'telegram' || provider.provider === 'discord') {
      return {
        connections,
        live,
        on: live.some(connection => connection.enabled),
        expired: connections.length > 0 && live.length === 0,
        connectable: provider.configured,
      }
    }
    const on = live.some(connection => connection.enabled)
    return { connections, live, on, expired: connections.length > 0 && live.length === 0, connectable }
  }
  const disconnectAll = (connections: readonly Connection[]): void => {
    void run(async () => {
      for (const connection of connections) await props.disconnect(connection.id)
      if (connections.some(connection => connection.provider === pendingProvider)) {
        setConsent(undefined)
        setPendingProvider(undefined)
      }
    })
  }
  const switchProvider = (provider: Provider): void => {
    const { connections, live, on, connectable } = stateOf(provider)
    // Email accounts, WhatsApp numbers, Telegram accounts, and Discord servers each hold their own sign-in,
    // so the provider switch pauses them instead of removing them.
    if (provider.provider === 'email' || provider.provider === 'whatsapp' || provider.provider === 'telegram' || provider.provider === 'discord') {
      if (on) {
        void run(async () => {
          for (const connection of live) if (connection.enabled) await props.setConnectorEnabled(connection.id, false)
        })
        return
      }
      if (live.length > 0) {
        void run(async () => {
          for (const connection of live) await props.setConnectorEnabled(connection.id, true)
        })
        return
      }
      openDetail(provider.provider)
      if (connectable) setAddRequested(true)
      return
    }
    // Off disconnects: a user sees no use in a paused state between connected and not connected.
    if (on) { disconnectAll(connections); return }
    // A connection disabled before the switch meant disconnect turns back on without a new sign-in.
    if (live.length > 0) {
      void run(async () => { for (const connection of live) await props.setConnectorEnabled(connection.id, true) })
      return
    }
    // A public server needs no sign-in, so turning it on connects it at once.
    if (provider.noSignIn === true) { void run(() => props.connect({ provider: provider.provider, name: t(provider.provider) })); return }
    // A Salesforce org signs in through its own External Client App, which the form collects first.
    if (provider.provider === 'salesforce' && provider.configured) { openDetail(provider.provider); setSalesforceForm(true); return }
    // A Shopify connection installs into one store, which the form names first.
    if (provider.provider === 'shopify' && provider.configured) { openDetail(provider.provider); setShopifyForm(true); return }
    // A Ghost site connects with its own Admin API key, which the form collects.
    if (provider.provider === 'ghost' && provider.configured) { openDetail(provider.provider); setGhostForm(true); return }
    // An Azure DevOps connection reaches one organization, and an Oracle Cloud one a tenancy's server, which their forms name first.
    if (provider.provider === 'azure-devops' && provider.configured) { openDetail(provider.provider); setAzureDevOpsForm(true); return }
    if (provider.provider === 'oracle' && provider.configured) { openDetail(provider.provider); setOracleForm(true); return }
    if (provider.provider !== 'mcp' && provider.configured) { startSignIn(provider.provider); return }
    // Without sign-in or a token form there is nothing to turn on; the page says what setup is missing.
    openDetail(provider.provider)
    if (provider.provider === 'github' || provider.provider === 'mcp') openForm(provider.provider)
  }
  /** In the list, a switch that cannot connect opens the page explaining the missing setup; on that page it is disabled. */
  const providerSwitch = (provider: Provider, onPage = false) => {
    const { on, connectable } = stateOf(provider)
    return toggle(t(provider.provider), on, onPage && !connectable, () => { switchProvider(provider) })
  }
  const providerHint = (provider: Provider): string | undefined => {
    const { expired, connectable } = stateOf(provider)
    if (provider.authorizationFailure !== undefined) return t(provider.authorizationFailure === 'admin-consent-required' ? 'adminConsentRequired' : 'consentFailed')
    if (expired) return t(provider.provider === 'email' ? 'emailReconnect' : provider.provider === 'whatsapp' ? 'whatsappRelink'
      : provider.provider === 'telegram' ? 'telegramRelink' : provider.provider === 'discord' ? 'discordRelink'
        : provider.provider === 'slack' ? 'slackRelink' : 'reconnectHint')
    if (connectable) return undefined
    if (provider.provider === 'email') return t('emailSetupRequired')
    if (provider.provider === 'whatsapp') return t('whatsappUnavailable')
    if (provider.provider === 'telegram') return t('telegramUnavailable')
    if (provider.provider === 'discord') return t('discordUnavailable')
    if (provider.provider === 'slack') return t('slackUnavailable')
    return t(['gmail', 'google-drive', 'google-calendar', 'google-tasks', 'google-contacts', 'google-meet'].includes(provider.provider) ? 'googleSetupRequired'
      : ['microsoft-365', 'outlook', 'outlook-calendar', 'onedrive', 'sharepoint', 'teams', 'azure-devops'].includes(provider.provider) ? 'microsoftSetupRequired' : 'setupRequired')
  }
  const connectForm = (provider: 'mcp' | 'github') => <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    void run(async () => {
      await props.connect({ provider, name, endpoint: url, ...token === '' ? {} : { token } })
      setToken(''); setForm(undefined)
    })
  }}>
    <label className={css.field}>{t('name')}<input autoFocus required value={name} disabled={busy} onChange={(event) => { setName(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('endpoint')}<input required type="url" value={url} disabled={busy} onChange={(event) => { setUrl(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('token')}<input type="password" autoComplete="off" value={token} disabled={busy} onChange={(event) => { setToken(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('tokenHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('connect')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setToken(''); setForm(undefined) }}>{t('cancel')}</button></div>
  </form>
  const closeSalesforceForm = (): void => { setSalesforceSecret(''); setSalesforceForm(false) }
  const salesforceConnectForm = <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    const request = { domain: salesforceDomain, clientId: salesforceClientId, ...salesforceSecret === '' ? {} : { clientSecret: salesforceSecret } }
    closeSalesforceForm()
    startSignIn('salesforce', () => props.authorizeSalesforce(request))
  }}>
    <p className={css.hint}>{t('salesforceSetup')}</p>
    <label className={css.field}>{t('salesforceDomain')}<input autoFocus required placeholder="acme.my.salesforce.com" value={salesforceDomain} disabled={busy} onChange={(event) => { setSalesforceDomain(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('salesforceClientId')}<input required autoComplete="off" value={salesforceClientId} disabled={busy} onChange={(event) => { setSalesforceClientId(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('salesforceClientSecret')}<input type="password" autoComplete="off" value={salesforceSecret} disabled={busy} onChange={(event) => { setSalesforceSecret(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('tokenHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('consent')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={closeSalesforceForm}>{t('cancel')}</button></div>
  </form>
  const shopifyConnectForm = <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    const request = { shop: shopifyShop }
    setShopifyForm(false)
    startSignIn('shopify', () => props.authorizeShopify(request))
  }}>
    <label className={css.field}>{t('shopifyShop')}<input autoFocus required placeholder="your-store.myshopify.com" value={shopifyShop} disabled={busy} onChange={(event) => { setShopifyShop(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('shopifyHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('consent')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setShopifyForm(false) }}>{t('cancel')}</button></div>
  </form>
  const closeGhostForm = (): void => { setGhostKey(''); setGhostForm(false) }
  const ghostConnectForm = <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    const request = { url: ghostUrl, adminApiKey: ghostKey }
    void run(async () => {
      await props.connectGhost(request)
      closeGhostForm()
    })
  }}>
    <p className={css.hint}>{t('ghostHint')}</p>
    <label className={css.field}>{t('ghostUrl')}<input autoFocus required placeholder={t('ghostUrlPlaceholder')} value={ghostUrl} disabled={busy} onChange={(event) => { setGhostUrl(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('ghostAdminApiKey')}<input required type="password" autoComplete="off" value={ghostKey} disabled={busy} onChange={(event) => { setGhostKey(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('tokenHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('connect')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={closeGhostForm}>{t('cancel')}</button></div>
  </form>
  const azureDevOpsConnectForm = <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    const request = { organization: azureDevOpsOrganization }
    setAzureDevOpsForm(false)
    startSignIn('azure-devops', () => props.authorizeAzureDevOps(request))
  }}>
    <label className={css.field}>{t('azureDevOpsOrganization')}<input autoFocus required placeholder={t('azureDevOpsPlaceholder')} value={azureDevOpsOrganization} disabled={busy} onChange={(event) => { setAzureDevOpsOrganization(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('azureDevOpsHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('consent')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setAzureDevOpsForm(false) }}>{t('cancel')}</button></div>
  </form>
  const closeOracleForm = (): void => { setOracleSecret(''); setOracleForm(false) }
  const oracleConnectForm = <form className={css.card} onSubmit={(event) => {
    event.preventDefault()
    const request = { server: oracleServer, domain: oracleDomain, clientId: oracleClientId, ...oracleSecret === '' ? {} : { clientSecret: oracleSecret } }
    closeOracleForm()
    startSignIn('oracle', () => props.authorizeOracle(request))
  }}>
    <p className={css.hint}>{t('oracleSetup')}</p>
    <label className={css.field}>{t('oracleServer')}<input autoFocus required type="url" value={oracleServer} disabled={busy} onChange={(event) => { setOracleServer(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('oracleDomain')}<input required placeholder={t('oracleDomainPlaceholder')} value={oracleDomain} disabled={busy} onChange={(event) => { setOracleDomain(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('oracleClientId')}<input required autoComplete="off" value={oracleClientId} disabled={busy} onChange={(event) => { setOracleClientId(event.currentTarget.value) }} /></label>
    <label className={css.field}>{t('oracleClientSecret')}<input type="password" autoComplete="off" value={oracleSecret} disabled={busy} onChange={(event) => { setOracleSecret(event.currentTarget.value) }} /></label>
    <p className={css.hint}>{t('tokenHint')}</p>
    <div className={css.actions}><button type="submit" className={css.primaryAction} disabled={busy}>{t('consent')}</button><button type="button" className={css.secondaryAction} disabled={busy} onClick={closeOracleForm}>{t('cancel')}</button></div>
  </form>
  /** Search and its action, on the title row so the field's centre rides the heading's optical centre. */
  const searchBar = page === 'skills' && selectedSkillId === undefined ? <div className={css.toolbar}>
    <input
      className={css.search}
      type="search"
      aria-label={t(mode === 'catalog' ? 'searchCatalog' : 'searchSkills')}
      placeholder={t(mode === 'catalog' ? 'searchCatalog' : 'searchSkills')}
      value={mode === 'catalog' ? catalogQuery : query}
      onChange={(event) => { const next = event.currentTarget.value; if (mode === 'catalog') setCatalogQuery(next); else setQuery(next) }}
    />
    {mode === 'catalog'
      ? displayMenu
      : <button type="button" className={css.primaryAction} disabled={busy} title={t('importHint')} onClick={() => { openImport() }}>{t('import')}</button>}
  </div> : undefined
  const connectorSearch = <div className={css.toolbar}>
    <input
      className={css.search}
      type="search"
      aria-label={t('searchConnectors')}
      placeholder={t('searchConnectors')}
      value={connectorQuery}
      onChange={(event) => { setConnectorQuery(event.currentTarget.value) }}
    />
  </div>
  /** Providers whose name, description, or connected accounts contain every word of the search, in list order. */
  const matchingProviders = (snapshot?.providers ?? []).filter((provider) => {
    const words = connectorQuery.trim().toLowerCase().split(/\s+/).filter(word => word !== '')
    if (words.length === 0) return true
    const accounts = (snapshot?.connectors ?? [])
      .filter(connection => connection.provider === provider.provider).map(connection => connection.name)
    const text = [t(provider.provider), t(`${provider.provider}Description`), ...accounts].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
  const searchingConnectors = connectorQuery.trim() !== ''
  /** The connector category whose full list the address opens, or undefined on the index and on a connector's page. */
  const selectedConnectorCategory = CONNECTOR_CATEGORIES.find(category => selectedConnector === `${CATEGORY_DETAIL_PREFIX}${category}`)
  /**
   * The providers of one category, in the category's reading order.
   * @param providers - the providers to pick from.
   * @param category - the category whose providers are kept.
   * @returns those providers, ordered as {@link connectorCategory} lists them.
   */
  const inCategory = (providers: readonly Provider[], category: ConnectorCategory | undefined): Provider[] => providers
    .filter(provider => connectorCategory[provider.provider] === category)
    .sort((left, right) => (connectorRank.get(left.provider) ?? 0) - (connectorRank.get(right.provider) ?? 0))
  /** Every provider of the open category page. */
  const categoryPageRows = inCategory(snapshot?.providers ?? [], selectedConnectorCategory)
  /**
   * The rows a category shows on the index: every connector with an account, and the others in reading order
   * until the preview is full. A search shows every match.
   * @param rows - the category's providers, in its reading order.
   * @returns the rows drawn above the category's View all link.
   */
  const previewRows = (rows: readonly Provider[]): readonly Provider[] => {
    if (searchingConnectors) return rows
    let room = CATEGORY_PREVIEW - rows.filter(provider => stateOf(provider).connections.length > 0).length
    return rows.filter((provider) => {
      if (stateOf(provider).connections.length > 0) return true
      room -= 1
      return room >= 0
    })
  }
  /** Every provider in one list, in the order a reader scans names alphabetically. */
  const alphabeticalProviders = [...matchingProviders]
    .sort((left, right) => t(left.provider).localeCompare(t(right.provider), undefined, { sensitivity: 'base' }))
  const providerRow = (provider: Provider) => <article key={provider.provider} className={css.connectorRow}>
    <button type="button" className={css.connectorOpen} onClick={() => { openDetail(provider.provider) }}>
      {connectorIcon(provider.provider)}
      <span className={css.skillSummary}><strong>{t(provider.provider)}</strong><span className={css.connectorDescription}>{t(`${provider.provider}Description`)}</span>{(stateOf(provider).expired || provider.authorizationFailure !== undefined) && <span className={css.attention}>{providerHint(provider)}</span>}</span>
    </button>
    {providerSwitch(provider)}
  </article>
  const catalogVisible = (page === 'skills' ? selectedSkillId : selectedConnector) === undefined
  // Nothing the list owns is drawn while the first read is in flight, so the
  // page shows the header and the spinner alone.
  const loading = snapshot === undefined && !failed
  return <div ref={sectionTop} className={`${css.section} ${css.compact}`}>
    {catalogVisible && <SectionHeader title={t(page === 'connectors' && props.view === 'all' ? 'allConnectors' : page)} description={t(page === 'skills' ? (mode === 'catalog' ? 'skillCatalogIntro' : 'skillsIntro') : 'connectorsIntro')} />}
    {/* The only progress worth a line is a sign-in the reader is waiting to see open; every other
        operation answers in place, so the page shows no saving state. */}
    {signingIn && <p role="status" className={css.hint}>{t('openingSignIn')}</p>}
    {failed && <p role="alert">{t('failed')}</p>}
    {loading && <LoadingBlock label={t('loading')} />}
    {!loading && (page === 'skills' ? <>
      <input ref={fileInput} type="file" accept=".md,.zip,.skill" className={css.upload} aria-label={t('importFile')} onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        if (file !== undefined) void run(async () => { setImportResult(await props.importSkill([await upload(file)])) })
        event.currentTarget.value = ''
      }} />
      <Modal
        open={importOpen}
        onClose={() => { setImportOpen(false) }}
        title={t('import')}
        headless
        className={`${css.section} ${css.skillModal ?? ''}`}
      >
        <div className={css.skillModalHeader}>
          <h2>{t('import')}</h2>
          <button type="button" className={css.skillModalClose} aria-label={t('close')} onClick={() => { setImportOpen(false) }}>
            <IconCloseOutline16 size={14} />
          </button>
        </div>
        <div className={`${css.skillModalContent ?? ''} no-scrollbar`}>
          <div className={css.importBody}>
            <form className={css.card} onSubmit={(event) => { event.preventDefault(); submitReference() }}>
              <label className={css.field}>{t('importReference')}
                <input
                  autoFocus value={reference} disabled={busy} placeholder={t('importReferencePlaceholder')}
                  onChange={(event) => { setReference(event.currentTarget.value) }}
                />
              </label>
              <div className={css.actions}>
                <button type="submit" className={css.primaryAction} disabled={busy || reference.trim() === ''}>{t('importAction')}</button>
                <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { fileInput.current?.click() }}>{t('importFile')}</button>
              </div>
              {importResult !== undefined && importResult.imported.length > 0 && <p className={css.importResult}>{t('importedSkills')}: {importResult.imported.join(', ')}</p>}
              {importResult !== undefined && importResult.skipped.length > 0 && <p className={css.hint}>{t('skippedBuiltIn')}: {importResult.skipped.map(skip => skip.name).join(', ')}</p>}
              {importResult !== undefined && importResult.incomplete.length > 0 && <p className={css.hint}>{t('incompleteSkills')}: {importResult.incomplete.map(entry => `${entry.name} (${entry.missing.join(', ')})`).join('; ')}</p>}
            </form>
            <div className={css.agentGroups}>
              {agentSkillsFailed && <p className={css.hint}>{t('agentSkillsUnavailable')}</p>}
              {agentSkills === undefined
                ? <LoadingBlock label={t('loading')} />
                : AGENTS.map((agent) => {
                  const rows = agentSkills.filter(skill => skill.agent === agent)
                  return <section key={agent} className={css.category}>
                    <h3 className={css.categoryHeader}>{t(agent)}<span className={css.categoryCount}>{rows.length}</span></h3>
                    {rows.length === 0
                      ? <p className={css.hint}>{t('agentSkillsEmpty')}</p>
                      : <div className={css.agentSkillList}>{rows.map(skill => <article key={skill.id} className={css.agentSkillRow}>
                        <span className={css.skillSummary}>
                          <span className={css.agentSkillName}>{humanSkillName(skill.name)}</span>
                          <span className={css.agentSkillDescription}>{skill.description}</span>
                        </span>
                        <span className={css.switchCell}>{agentSkillSwitch(skill)}</span>
                      </article>)}</div>}
                  </section>
                })}
            </div>
          </div>
        </div>
      </Modal>
      {selectedSkillId === undefined ? <>
        {modeSwitch}
        {searchBar}
        {mode === 'catalog' ? <>
          {catalog === null && <p className={css.hint}>{t('catalogUnavailable')}</p>}
          {catalog !== undefined && catalog !== null && (view === 'category' && catalogQuery.trim() === ''
            ? <div className={css.connectorList}>{catalogCategories.map(category => <article
              key={category.name} className={css.connectorRow}
            >
              <button type="button" className={css.connectorOpen} onClick={() => { openDetail(`${CATEGORY_DETAIL_PREFIX}${category.name}`) }}>
                <span className={css.skillSummary}><strong>{categoryLabel(category.name)}</strong></span>
              </button>
              <span className={css.meta}>{category.skills}</span>
            </article>)}</div>
            : <div className={css.connectorList}>{allRows.map(catalogRow)}</div>)}
        </> : <>
          {snapshot !== undefined && snapshot.skills.length > 0 && matchingSkills.length === 0 && <p className={css.hint}>{t('noMatches')}</p>}
          <div className={css.connectorList}>{matchingSkills.map(skill => <article key={skill.id} className={css.connectorRow}>
            <button type="button" className={css.connectorOpen} onClick={() => { openDetail(skill.id) }}>
              <span className={css.skillSummary}>
                <strong>{humanSkillName(skill.name)}</strong>
                <span className={css.connectorDescription}>{skill.description}</span>
              </span>
            </button>
            <span className={css.switchCell}>{setupSpinner(skill.name)}{setupWarning(skill.name)}{skillSwitch(skill)}</span>
          </article>)}</div>
        </>}
      </> : selectedCategory !== undefined
        ? <article className={css.connectorDetail}>
          <div className={css.connectorHeading}><h2>{categoryLabel(selectedCategory)}</h2></div>
          <p className={css.meta}>{catalogRows(selectedCategory).length} {t('skillsWord')}</p>
          {catalogPacks(selectedCategory).length > 0
            && <div className={css.connectorList}>{catalogPacks(selectedCategory).map(packRow)}</div>}
          {packFailures.length > 0 && <p role="alert">{t('catalogPackFailed')} {packFailures.map(humanSkillName).join(', ')}</p>}
          <div className={css.connectorList}>{catalogRows(selectedCategory).map(catalogRow)}</div>
        </article>
        : selectedSkill !== undefined
          ? <article className={`${css.connectorDetail} ${css.skillContent}`}>
            <div className={css.connectorHeading}><h2>{humanSkillName(selectedSkill.name)}</h2>{skillSwitch(selectedSkill)}</div>
            <p className={css.detailDescription}>{selectedSkill.description}</p>
            <p className={css.meta}>{t('personalSkill')}</p>
            {selectedSkill.modelInvocable !== undefined && <div className={css.connectorRow}>
              <span className={css.skillSummary}>
                <strong>{t('modelInvocation')}</strong>
                <span className={css.connectorDescription}>{t('modelInvocationHint')}</span>
              </span>
              <span className={css.switchCell}>{toggle(t('modelInvocation'), selectedSkill.modelInvocable, false, () => {
                void run(() => props.setSkillModelInvocable(selectedSkill.name, !selectedSkill.modelInvocable))
              })}</span>
            </div>}
            <div className={css.instructions}>
              <MarkdownText
                key={selectedSkill.id}
                text={selectedSkill.content}
                animation={false}
                labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('footnotes'), imageUnavailable: t('imageUnavailable') }}
              />
            </div>
            {selectedSkill.files.length > 0 && <div>
              <h3>{t('files')}</h3>
              <ul className={css.fileList}>{selectedSkill.files.map(path => <li key={path}>{path}</li>)}</ul>
            </div>}
            <div className={css.detailActions}><button type="button" className={css.primaryAction} disabled={busy} onClick={() => {
              void run(async () => { await props.removeSkill(selectedSkill.name); props.showDetail(undefined) })
            }}>{t('removeSkill')}</button></div>
          </article>
          : catalogSkill !== undefined
            ? <article className={`${css.connectorDetail} ${css.skillContent}`}>
              <div className={css.connectorHeading}><h2>{catalogSkill.name}</h2>{catalogSwitch(catalogSkill)}</div>
              <p className={css.detailDescription}>{catalogSkill.description}</p>
              <p className={css.meta}>{categoryLabel(catalogSkill.category)} · {t('catalogDownloads')} {catalogSkill.downloads.toLocaleString()}</p>
              <p className={css.meta}>{t('source')} {catalogSkill.path}</p>
              {catalogSkill.requires !== undefined && catalogSkill.requires.length > 0
                && <p className={css.meta}>{t('catalogRequires')} {catalogSkill.requires.map(humanSkillName).join(', ')}</p>}
              <div className={css.instructions}>
                {preview?.name === catalogSkill.name
                  ? <MarkdownText
                    key={catalogSkill.name}
                    text={preview.text}
                    animation={false}
                    controls={{ table: false }}
                    labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('footnotes'), imageUnavailable: t('imageUnavailable') }}
                  />
                  : <LoadingBlock label={t('loading')} />}
              </div>
            </article>
            : snapshot !== undefined && <p className={css.hint}>{t('skillMissing')}</p>}
    </> : <>
      {providerDetail === undefined && selectedConnectorCategory === undefined && snapshot !== undefined && connectorSearch}
      {providerDetail === undefined && selectedConnectorCategory === undefined && snapshot !== undefined && matchingProviders.length === 0 && <p className={css.hint}>{t('noConnectorMatches')}</p>}
      {selectedConnectorCategory !== undefined ? <article className={css.connectorDetail}>
        <div className={css.connectorHeading}><h2>{t(selectedConnectorCategory)}</h2></div>
        <p className={css.meta}>{categoryPageRows.length} {t('connectorsWord')}</p>
        <div className={css.connectorList}>{categoryPageRows.map(providerRow)}</div>
      </article> : providerDetail === undefined ? props.view === 'all'
        ? <div className={css.connectorList}>{alphabeticalProviders.map(providerRow)}</div>
        : <div className={css.connectorGroups}>{CONNECTOR_CATEGORIES.map((category) => {
          const rows = inCategory(matchingProviders, category)
          const shown = previewRows(rows)
          return rows.length === 0 ? null : <section key={category} className={css.category}>
            <div className={css.categoryBar}>
              <h3 className={css.categoryHeader}>{t(category)}</h3>
              {shown.length < rows.length && <button type="button" className={css.viewAll} onClick={() => { openDetail(`${CATEGORY_DETAIL_PREFIX}${category}`) }}>
                {t('viewAll')}<span className={css.categoryCount}>{rows.length}</span><IconChevronRightOutline14 />
              </button>}
            </div>
            <div className={css.connectorList}>{shown.map(providerRow)}</div>
          </section>
        })}</div> : <article className={css.connectorDetail}>
        <div className={css.connectorHeading}>
          {connectorIcon(providerDetail.provider, true)}
          <h2>{t(providerDetail.provider)}</h2>
          {providerDetail.provider !== 'mcp' && providerDetail.provider !== 'email' && providerDetail.provider !== 'whatsapp' && providerDetail.provider !== 'telegram' && providerDetail.provider !== 'discord' && providerSwitch(providerDetail, true)}
        </div>
        <p className={css.detailDescription}>{t(`${providerDetail.provider}Description`)}</p>
        {providerDetail.provider === 'email' ? providerDetail.configured
          ? <EmailAccounts
            t={t}
            busy={busy}
            connections={stateOf(providerDetail).connections}
            run={run}
            toggle={toggle}
            connectEmail={props.connectEmail}
            updateEmail={props.updateEmail}
            setConnectorEnabled={props.setConnectorEnabled}
            disconnect={props.disconnect}
            startWithForm={addRequested}
          />
          : <p className={css.hint}>{t('emailSetupRequired')}</p>
          : providerDetail.provider === 'whatsapp' ? providerDetail.configured
            ? <WhatsAppAccounts
              t={t}
              busy={busy}
              connections={stateOf(providerDetail).connections}
              run={run}
              toggle={toggle}
              startWhatsAppPairing={props.startWhatsAppPairing}
              whatsAppPairing={props.whatsAppPairing}
              cancelWhatsAppPairing={props.cancelWhatsAppPairing}
              whatsAppPhoneCode={props.whatsAppPhoneCode}
              setConnectorEnabled={props.setConnectorEnabled}
              disconnect={props.disconnect}
              refresh={refreshList}
              startWithPairing={addRequested}
            />
            : <p className={css.hint}>{t('whatsappUnavailable')}</p>
            : providerDetail.provider === 'telegram' ? providerDetail.configured
              ? <TelegramAccounts
                t={t}
                busy={busy}
                connections={stateOf(providerDetail).connections}
                run={run}
                toggle={toggle}
                startTelegramPairing={props.startTelegramPairing}
                startTelegramQrPairing={props.startTelegramQrPairing}
                telegramPairing={props.telegramPairing}
                submitTelegramCode={props.submitTelegramCode}
                submitTelegramPassword={props.submitTelegramPassword}
                cancelTelegramPairing={props.cancelTelegramPairing}
                setConnectorEnabled={props.setConnectorEnabled}
                disconnect={props.disconnect}
                refresh={refreshList}
                startWithPairing={addRequested}
              />
              : <p className={css.hint}>{t('telegramUnavailable')}</p>
              : providerDetail.provider === 'discord' ? providerDetail.configured
                ? <DiscordAccounts
                  t={t}
                  busy={busy}
                  connections={stateOf(providerDetail).connections}
                  run={run}
                  toggle={toggle}
                  setConnectorEnabled={props.setConnectorEnabled}
                  disconnect={props.disconnect}
                  refresh={refreshList}
                  startInstall={() => { startSignIn('discord') }}
                  startWithInstall={addRequested}
                />
                : <p className={css.hint}>{t('discordUnavailable')}</p>
                : providerDetail.provider === 'mcp' ? <>
                  <div className={css.serverList}>{stateOf(providerDetail).connections.map(connection => <div
                    key={connection.id}
                    className={css.serverRow}
                  >
                    <span className={css.skillSummary}>
                      <strong>{connection.name}</strong>
                      <span className={css.address}>{connection.endpoint}</span>
                      {!connection.connected && <span className={css.attention}>{t('serverUnavailable')}</span>}
                    </span>
                    <button type="button" className={css.textAction} disabled={busy} onClick={() => { disconnectAll([connection]) }}>{t('remove')}</button>
                  </div>)}</div>
                  {form === undefined && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { openForm('mcp') }}>{t('addServer')}</button>}
                </> : <>
                  {providerHint(providerDetail) !== undefined && <p className={css.hint}>{providerHint(providerDetail)}</p>}
                  {providerDetail.authorizationFailure === 'admin-consent-required' && providerDetail.adminConsentUrl !== undefined && <a
                    className={css.textAction} href={providerDetail.adminConsentUrl} target="_blank" rel="noopener noreferrer"
                  >{t('adminConsentLink')}</a>}
                  {stateOf(providerDetail).live.map(connection => (
                    <p key={connection.id} className={css.address}>{connection.microsoft?.username ?? connection.name}</p>
                  ))}
                  <div className={css.actions}>
                    {providerDetail.provider === 'github' && stateOf(providerDetail).live.length === 0 && form === undefined && <button type="button" className={css.textAction} disabled={busy} onClick={() => { openForm('github') }}>{t('useToken')}</button>}
                    {providerDetail.provider === 'salesforce' && providerDetail.configured && stateOf(providerDetail).live.length === 0 && !salesforceForm && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setSalesforceForm(true) }}>{t('salesforceConnect')}</button>}
                    {providerDetail.provider === 'azure-devops' && providerDetail.configured && stateOf(providerDetail).live.length === 0 && !azureDevOpsForm && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setAzureDevOpsForm(true) }}>{t('azureDevOpsConnect')}</button>}
                    {providerDetail.provider === 'oracle' && providerDetail.configured && stateOf(providerDetail).live.length === 0 && !oracleForm && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setOracleForm(true) }}>{t('oracleConnect')}</button>}
                    {providerDetail.provider === 'shopify' && providerDetail.configured && !shopifyForm && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setShopifyForm(true) }}>{t(stateOf(providerDetail).live.length === 0 ? 'shopifyConnect' : 'shopifyConnectAnother')}</button>}
                    {providerDetail.provider === 'ghost' && providerDetail.configured && !ghostForm && <button type="button" className={css.secondaryAction} disabled={busy} onClick={() => { setGhostForm(true) }}>{t(stateOf(providerDetail).live.length === 0 ? 'ghostConnect' : 'ghostConnectAnother')}</button>}
                  </div>
                  {providerDetail.provider === 'salesforce' && salesforceForm && salesforceConnectForm}
                  {providerDetail.provider === 'shopify' && shopifyForm && shopifyConnectForm}
                  {providerDetail.provider === 'ghost' && ghostForm && ghostConnectForm}
                  {providerDetail.provider === 'azure-devops' && azureDevOpsForm && azureDevOpsConnectForm}
                  {providerDetail.provider === 'oracle' && oracleForm && oracleConnectForm}
                </>}
        {form !== undefined && connectForm(form)}
        {providerDetail.skills.length > 0 && <>
          <h3>{t('skills')}</h3>
          <p className={css.hint}>{t('connectorSkillsHint')}</p>
          <div className={css.connectorList}>{providerDetail.skills.map(skill => <article key={skill.id} className={css.connectorRow}>
            <button type="button" className={css.connectorOpen} onClick={() => { setConnectorSkillId(skill.id) }} aria-haspopup="dialog">
              <span className={css.skillSummary}>
                <strong>{humanSkillName(skill.name)}</strong>
                <span className={css.connectorDescription}>{skill.description}</span>
              </span>
            </button>
          </article>)}</div>
        </>}
        <Modal
          open={setupFailure !== undefined}
          onClose={() => { setSetupFailure(undefined) }}
          title={t('setupFailedTitle')}
          closeLabel={t('close')}
          className={css.setupFailureDialog ?? ''}
          footer={(
            <>
              <Button variant="outline" onClick={() => { setSetupFailure(undefined) }}>{t('close')}</Button>
              <Button variant="primary" disabled={busy} onClick={() => {
                setSetupFailure(undefined)
                void run(() => props.retryReverseEngineering())
              }}>{t('retry')}</Button>
            </>
          )}
        >
          <p className={css.setupFailureText}>{setupFailure}</p>
        </Modal>
        {connectorSkill !== undefined && <Modal
          open
          onClose={() => { setConnectorSkillId(undefined) }}
          title={humanSkillName(connectorSkill.name)}
          closeLabel={t('close')}
          className={`${css.section} ${css.compact} ${css.skillModal ?? ''}`}
          contentClassName={`${css.skillModalContent ?? ''} ${css.skillContent ?? ''} no-scrollbar`}
        >
          <p className={css.detailDescription}>{connectorSkill.description}</p>
          <MarkdownText key={connectorSkill.id} text={connectorSkill.content} animation={false} controls={{ table: false }} labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('footnotes'), imageUnavailable: t('imageUnavailable') }} />
        </Modal>}
      </article>}
      {consent !== undefined && <div ref={consentCard} className={css.card}><a href={consent} target="_blank" rel="noreferrer" onClick={(event) => {
        const shell = window as Window & { avnDesktop?: { browser?: { openExternal: (url: string) => Promise<void> } } }
        const desktop = shell.avnDesktop?.browser
        if (desktop !== undefined) { event.preventDefault(); void run(() => desktop.openExternal(consent)) }
      }}>{t('consent')}</a><p className={css.hint}>{t('consentHint')}</p></div>}
    </>)}
  </div>
}

/** Settings header action for returning from a skill or connector page to its list. */
export type DetailBackProps = PropsRuntime<'settings.action'> & PropsLocale<'settings.integrations'>

/**
 * Render the skill and connector pages' header navigation.
 * @param props - the active section's address and localized button label.
 * @returns a back button while a skill or connector page is open.
 */
export function DetailBack(props: DetailBackProps) {
  if ((props.section !== 'skills' && props.section !== 'connectors' && props.section !== 'all-connectors') || props.detail === undefined) return null
  const label = props.t(props.section === 'skills' ? 'backToSkills' : 'backToConnectors')
  return <button type="button" data-settings-back className={css.detailBack} aria-label={label} title={label} onClick={() => { props.showDetail(undefined) }}>
    <IconChevronLeftOutline14 />
  </button>
}
