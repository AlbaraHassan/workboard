export type Feature = 'prs' | 'loops' | 'slack' | 'meetings' | 'checks' | 'merge' | 'trello' | 'day' | 'guard' | 'voice' | 'vault'

export const FEATURES: Feature[] = ['prs', 'loops', 'slack', 'meetings', 'checks', 'merge', 'trello', 'day', 'guard', 'voice', 'vault']

/** Listed when a settings file names no features: everything but `voice` and `vault`, which must be asked for. */
export const DEFAULT_FEATURES: Feature[] = FEATURES.filter(one => one !== 'voice' && one !== 'vault')

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export type Meetings = { about: string; signs: string[]; people: string[]; notThese: string[] }

export type WorkboardConfig = {
  features: Feature[]
  linked: Record<string, string[]>
  checkouts: Record<string, string>
  homeRepo: string
  trelloBoard: string
  checkPython: string
  strict: boolean
  dayModel: string
  syncModel: string
  syncEffort: string
  meetings: Meetings
  slackUserId: string
  slackServer: string
  style: string
  context: string
  watchBases: string[]
  voicePython: string
  voiceMonths: number
  vaultPath: string
  vaultTools: string
  vaultPython: string
  vaultProject: string
  vaultPrivate: string[]
  project: string
  autoOpen: boolean
  source: string
}

export const DEFAULT_CONFIG: WorkboardConfig = {
  features: [...DEFAULT_FEATURES],
  linked: {},
  checkouts: {},
  homeRepo: '',
  trelloBoard: '',
  checkPython: '',
  strict: false,
  dayModel: 'haiku',
  syncModel: 'sonnet',
  syncEffort: 'low',
  meetings: { about: '', signs: [], people: [], notThese: [] },
  slackUserId: '',
  slackServer: '',
  style: '',
  context: '',
  watchBases: [],
  voicePython: 'python3',
  voiceMonths: 6,
  vaultPath: '',
  vaultTools: '',
  vaultPython: 'python3',
  vaultProject: '',
  vaultPrivate: [],
  project: '',
  autoOpen: true,
  source: '',
}

export const cfg: WorkboardConfig = { ...DEFAULT_CONFIG, features: [...DEFAULT_FEATURES] }

export function setConfig(next: WorkboardConfig): void {
  Object.assign(cfg, next)
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

/** One project's settings over the defaults; unknown or malformed fields keep the default. */
export function toConfig(raw: unknown, source = ''): WorkboardConfig {
  const body = obj(raw)
  const meetings = obj(body.meetings)
  const named: string[] = Array.isArray(body.features) ? strings(body.features) : DEFAULT_FEATURES
  const added = strings(body.addFeatures)
  const skipped = strings(body.skipFeatures)
  const listed = FEATURES.filter(one => (named.includes(one) || added.includes(one)) && !skipped.includes(one))
  const months = typeof body.voiceMonths === 'number' && Number.isFinite(body.voiceMonths) ? Math.round(body.voiceMonths) : 0

  return {
    features: listed,
    linked: Object.fromEntries(Object.entries(obj(body.linked)).map(([key, value]) => [key, strings(value)])),
    checkouts: Object.fromEntries(
      Object.entries(obj(body.checkouts)).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
    ),
    homeRepo: /^[\w.-]+\/[\w.-]+$/.test(str(body.homeRepo, '').trim()) ? str(body.homeRepo, '').trim() : '',
    trelloBoard: str(body.trelloBoard, ''),
    checkPython: str(body.checkPython, ''),
    strict: body.strict === true,
    dayModel: str(body.dayModel, DEFAULT_CONFIG.dayModel),
    syncModel: str(body.syncModel, DEFAULT_CONFIG.syncModel),
    syncEffort: EFFORTS.includes(str(body.syncEffort, '')) ? str(body.syncEffort, '') : DEFAULT_CONFIG.syncEffort,
    meetings: {
      about: str(meetings.about, ''),
      signs: strings(meetings.signs),
      people: strings(meetings.people),
      notThese: strings(meetings.notThese),
    },
    slackUserId: str(body.slackUserId, ''),
    slackServer: str(body.slackServer, '').trim(),
    style: Array.isArray(body.style) ? strings(body.style).join('\n') : str(body.style, ''),
    context: Array.isArray(body.context) ? strings(body.context).join('\n') : str(body.context, ''),
    watchBases: strings(body.watchBases).filter(one => /^[\w./-]+$/.test(one)),
    voicePython: str(body.voicePython, '').trim() || DEFAULT_CONFIG.voicePython,
    voiceMonths: months >= 1 && months <= 24 ? months : DEFAULT_CONFIG.voiceMonths,
    vaultPath: str(body.vaultPath, '').trim(),
    vaultTools: str(body.vaultTools, '').trim(),
    vaultPython: str(body.vaultPython, '').trim() || DEFAULT_CONFIG.vaultPython,
    vaultProject: str(body.vaultProject, '').trim(),
    vaultPrivate: strings(body.vaultPrivate).map(one => one.trim().toLowerCase()).filter(Boolean),
    project: str(body.project, '').trim(),
    autoOpen: body.autoOpen !== false,
    source,
  }
}

/** The home repo's own checkout when `homeRepo` is set and listed in `checkouts`; '' when the session root is the checkout. */
export function homeCheckout(config: WorkboardConfig = cfg): string {
  return config.homeRepo ? (config.checkouts[config.homeRepo.split('/')[1] ?? ''] ?? '') : ''
}

/** A feature is on when the project lists it and has what it needs to run. */
export function has(feature: Feature, config: WorkboardConfig = cfg): boolean {
  if (!config.features.includes(feature)) return false
  if (feature === 'slack') return has('loops', config) && config.slackUserId !== ''
  if (feature === 'meetings') return has('loops', config) && config.meetings.about !== ''
  if (feature === 'checks' || feature === 'merge') return config.checkPython !== ''
  if (feature === 'trello') return config.trelloBoard !== ''
  if (feature === 'voice') return has('slack', config) && config.voicePython !== ''
  if (feature === 'vault') return config.vaultPath !== '' && config.vaultTools !== ''

  return true
}

function base(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? ''
}

let userHome = ''
let userClaude = ''

/** The user's home folder and settings folder, read from the environment; without them both are worked out from the mod's own path. */
export function setHome(home: string | undefined, claude: string | undefined): void {
  userHome = (home ?? '').replace(/\/+$/, '')
  userClaude = (claude ?? '').replace(/\/+$/, '') || (userHome ? `${userHome}/.claude` : '')
}

export function claudeDir(pluginRoot: string): string {
  if (userClaude) return userClaude
  const at = pluginRoot.indexOf('/.claude/')

  return at >= 0 ? pluginRoot.slice(0, at + '/.claude'.length) : ''
}

/** The settings every project starts from: ~/.claude/workboard/defaults.json, or '' when that folder is not known. */
export function defaultsPath(pluginRoot: string): string {
  const home = claudeDir(pluginRoot)

  return home ? `${home}/workboard/defaults.json` : ''
}

/** A leading `~/` read as the home folder above ~/.claude; a path that needs a home it cannot find is ''. */
export function expandHome(path: string, pluginRoot: string): string {
  if (!path.startsWith('~/')) return path
  const home = userHome || claudeDir(pluginRoot).replace(/\/\.claude$/, '')

  return home ? `${home}/${path.slice(2)}` : ''
}

/** The defaults under a project's own settings: project keys win, `features` and `skipFeatures` come only from the project, `addFeatures` only from the defaults. */
export function mergeRaw(defaults: unknown, project: unknown): Record<string, unknown> {
  const shared = Object.entries(obj(defaults)).filter(
    ([key]) => key !== 'features' && key !== 'skipFeatures' && key !== 'project',
  )
  const own = Object.entries(obj(project)).filter(([key]) => key !== 'addFeatures')

  return Object.fromEntries([...shared, ...own])
}

function kebab(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** The name this project's data is kept under in the store: the `project` setting, else the session folder's name, else `default`. */
export function storeProject(root: string, config: WorkboardConfig = cfg): string {
  return kebab(config.project) || kebab(base(root)) || 'default'
}

/** Where a project's settings live: the repo's own .claude/workboard.json, then ~/.claude/workboard/<repo>.json. */
export function configPaths(root: string, pluginRoot: string): string[] {
  const home = claudeDir(pluginRoot)
  const name = base(root)

  return [
    ...(root ? [`${root.replace(/\/+$/, '')}/.claude/workboard.json`] : []),
    ...(home && name ? [`${home}/workboard/${name}.json`] : []),
  ]
}
