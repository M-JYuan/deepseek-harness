/** Desktop companion lifecycle, native input, 60fps smooth motion, shell actions and private status projection. */
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, screen } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import type { DesktopPetStatusSnapshot } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopLocale } from '../locale.ts'
import {
  PET_IPC, type PetAction, type PetConfig, type PetCursor, type PetFormat, type PetLayout,
  type PetRendererState, type PetRequest, type PetSurface,
} from '../pet-ipc.ts'
import { petStatusKeys } from '../pet-locale.ts'
import { createPetStatusChannel } from './channel.ts'
import { petRequest, PetPreferences } from './config.ts'
import { discoverPets, loadPet, type PetFile } from './loader.ts'
import { PET_WINDOW, placePet, waylandPet } from './position.ts'

interface Shell {
  locale(): DesktopLocale
  relabel(): void
  focus(): void
  openSession(id: string): void
  draft(text: string): void
}
const empty: DesktopPetStatusSnapshot = { items: [], scheduledCount: 0, updatedAt: 0 }

/** One controller per application, including through Host restarts and window recreation. */
export class DesktopPetController {
  readonly channel = createPetStatusChannel((snapshot) => { this.status(snapshot) })
  private readonly preferences = new PetPreferences(app.getPath('userData'))
  private readonly wayland = process.platform === 'linux'
    && (app.commandLine.getSwitchValue('ozone-platform') || process.env.XDG_SESSION_TYPE) === 'wayland'
  private readonly seen = new Map<string, number>()
  private readonly notices = new Map<string, Notification>()
  private snapshot = empty
  private config!: PetConfig
  private window: BrowserWindow | undefined
  private files: PetFile[] = []
  private asset = ''
  private assetFormat: PetFormat = 'builtin-3d'
  private loadVersion = 0
  private available = false
  private active = false
  private disposed = false
  private error: PetRendererState['error'] = null
  private frame: ReturnType<typeof setTimeout> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private center: [number, number] = [0, 0]
  private pos: [number, number] = [0, 0]
  private vel: [number, number] = [0, 0]
  private lastTickAt = 0
  private chasing = false
  private bounds = { ...PET_WINDOW }
  private layout: PetLayout = { x: 172, y: 235, below: false }
  private surface: PetSurface = 'pet'
  private capture = false
  private dragging = false
  private flinging = false
  private dragOffset: [number, number] | undefined
  private dragTarget: [number, number] | undefined
  private fetchQuest: {
    phase: 'toss' | 'chase' | 'catch' | 'return'
    origin: [number, number]
    target: [number, number]
    since: number
  } | undefined
  private menuOpen = false
  private lastCursor: PetCursor | undefined
  private destination: [number, number] | undefined
  private nextWalk = 0
  private ready = false
  private rendererReady = false
  private pendingAction: PetAction | undefined

  /** @param shell - Workspace-scoped navigation and application menu. */
  constructor(private readonly shell: Shell) {}

  /** Read settings once; no window is opened before entering the workspace. */
  async initialize(): Promise<void> {
    this.config = await this.preferences.read()
    ipcMain.handle(PET_IPC.getState, (event) => {
      if (!this.owns(event)) throw new Error('Invalid desktop pet sender')
      // PetApp subscribes before initial(); this can run before or after loadFile finishes.
      this.rendererReady = true
      this.flushAction()
      return this.state(true)
    })
    ipcMain.on(PET_IPC.request, this.receive)
    screen.on('display-added', this.reposition)
    screen.on('display-removed', this.reposition)
    screen.on('display-metrics-changed', this.reposition)
  }

  /** @param allowed - Workspace entered and not blocked by a mandatory update. */
  sync(allowed: boolean): void {
    if (this.disposed) return
    this.available = allowed
    if (!allowed || !this.config.enabled) { this.close(); return }
    if (!this.window) this.open()
    else this.publish()
  }

  /** @param active - Whether the primary window is in the foreground. */
  setMainWindowActive(active: boolean): void { this.active = active; this.publish() }

  /** Shell and tray share the same recovery actions, even if input is disabled. */
  menu(): MenuItemConstructorOptions[] {
    if (!this.available) return []
    const m = this.shell.locale().messages
    return [
      { label: this.config.enabled ? m.petHide : m.petShow, click: () => { this.configure({ enabled: !this.config.enabled }) } },
      { label: m.petThrough, type: 'checkbox', checked: this.config.clickThrough, click: () => { this.configure({ clickThrough: !this.config.clickThrough }) } },
      { label: `${m.petSettings}…`, click: () => { this.action('settings') } },
    ]
  }

  private open(): void {
    const root = app.getAppPath()
    try {
      if (this.wayland) this.resizeWayland()
      const w = new BrowserWindow({
        ...this.bounds, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
        resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
        skipTaskbar: true, hasShadow: false, alwaysOnTop: true, acceptFirstMouse: true,
        webPreferences: { preload: join(root, 'lib', 'preload-pet.cjs'), sandbox: true, contextIsolation: true,
          nodeIntegration: false, webSecurity: true, partition: 'desktop-pet' },
      })
      this.window = w
      w.setMenu(null)
      w.setAlwaysOnTop(true, 'floating')
      if (process.platform !== 'win32') w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      w.webContents.on('will-navigate', (event) => { event.preventDefault() })
      w.webContents.on('will-attach-webview', (event) => { event.preventDefault() })
      w.webContents.on('render-process-gone', () => { if (this.window === w) this.configure({ enabled: false }) })
      w.on('closed', () => { if (this.window === w) this.configure({ enabled: false }) })
      this.place(this.config.position)
      this.input()
      void this.loadCatalog(this.config.petsDir).then(async () => {
        if (this.window !== w) return
        if (!this.asset) throw new Error('Missing built-in pet')
        await w.loadFile(join(root, 'renderer', 'pet.html'))
        if (this.window !== w) return
        this.ready = true
        w.showInactive()
        this.channel.requestRefresh()
        this.publish(true)
        this.flushAction()
        if (!this.wayland) this.scheduleTick()
      }).catch(() => { if (this.window === w) this.failed() })
    } catch { this.failed() }
  }

  private scheduleTick(): void {
    clearTimeout(this.frame)
    this.frame = undefined
    if (this.disposed || !this.window || this.wayland || !this.ready) return
    const insideWindow = this.lastCursor !== undefined
      && this.lastCursor.x >= -24 && this.lastCursor.x <= PET_WINDOW.width + 24
      && this.lastCursor.y >= -24 && this.lastCursor.y <= PET_WINDOW.height + 24
    const fast = this.dragging || this.flinging || !!this.fetchQuest || this.config.wanderMode !== 'off'
      || insideWindow || Math.abs(this.vel[0]) > 4 || Math.abs(this.vel[1]) > 4
    this.frame = setTimeout(() => {
      this.tick()
      this.scheduleTick()
    }, fast ? 16 : 36)
  }

  private failed(): void {
    console.warn('Desktop pet failed to load')
    this.config.enabled = false
    this.close()
    this.shell.relabel()
  }

  private close(): void {
    ++this.loadVersion
    const w = this.window
    this.window = undefined
    clearTimeout(this.frame)
    this.frame = undefined
    this.ready = this.rendererReady = this.dragging = this.flinging = this.capture = this.menuOpen = this.chasing = false
    this.surface = 'pet'
    this.vel = [0, 0]
    this.lastTickAt = 0
    this.lastCursor = this.pendingAction = this.destination = this.dragOffset = this.dragTarget = this.fetchQuest = undefined
    this.asset = ''
    for (const notice of this.notices.values()) notice.close()
    this.notices.clear()
    if (w && !w.isDestroyed()) w.destroy()
  }

  private owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const w = this.window
    return !!w && !w.isDestroyed() && this.available && event.sender === w.webContents && event.senderFrame === w.webContents.mainFrame
  }

  private readonly receive = (event: IpcMainEvent, raw: unknown): void => {
    if (!this.owns(event)) return
    const request = petRequest.safeParse(raw)
    if (!request.success) return
    void this.handle(request.data).catch(() => { this.error = 'load'; this.publish() })
  }

  private async handle(request: PetRequest): Promise<void> {
    switch (request.kind) {
      case 'input': this.capture = request.capture; this.input(); break
      case 'surface': this.setSurface(request.surface); break
      case 'focus': this.shell.focus(); break
      case 'session': this.focusSession(request.id); break
      case 'prompt': this.shell.draft(request.text); break
      case 'menu': this.contextMenu(); break
      case 'hide': this.configure({ enabled: false }); break
      case 'affection': this.configure({ affection: Math.min(9999, this.config.affection + 1) }); break
      case 'fetch': this.startFetch(); break
      case 'dragStart': {
        if (this.wayland) break
        const cursor = screen.getCursorScreenPoint()
        this.dragging = true
        this.flinging = false
        this.fetchQuest = undefined
        this.dragOffset = [this.center[0] - cursor.x, this.center[1] - cursor.y]
        this.dragTarget = undefined
        this.vel = [0, 0]
        this.input()
        this.scheduleTick()
        break
      }
      case 'drag': {
        if (this.wayland) break
        this.dragging = true
        this.flinging = false
        this.fetchQuest = undefined
        this.dragOffset = undefined
        this.input()
        const [x, y] = this.dragTarget ?? this.center
        this.dragTarget = [x + request.dx, y + request.dy]
        this.place(this.dragTarget)
        break
      }
      case 'savePosition': {
        if (this.wayland) break
        const wasAnchored = !!this.dragOffset
        const releaseSpeed = Math.hypot(this.vel[0], this.vel[1])
        this.dragging = false
        this.dragOffset = undefined
        this.dragTarget = undefined
        this.input()
        this.nextWalk = Date.now() + 2600
        if (wasAnchored && releaseSpeed > 220) {
          const cap = Math.min(1, 1080 / releaseSpeed)
          this.vel = [this.vel[0] * cap, this.vel[1] * cap]
          this.flinging = true
          this.scheduleTick()
          this.pushCursor(this.vel[0], this.vel[1], Math.min(1, releaseSpeed / 520), Math.sign(this.vel[0]))
        } else {
          this.flinging = false
          this.vel = [0, 0]
          this.configure({ position: this.center })
          this.pushCursor(0, 0, 0, 0)
        }
        break
      }
      case 'resetPosition':
        if (!this.wayland) {
          this.vel = [0, 0]
          this.flinging = false
          this.fetchQuest = undefined
          this.place(null)
          this.configure({ position: null })
        }
        break
      case 'choose': {
        const w = this.window
        if (!w) return
        const result = await dialog.showOpenDialog(w, { properties: ['openDirectory'], title: this.shell.locale().messages.petDirectory })
        const folder = result.filePaths[0]
        if (w === this.window && !result.canceled && folder) await this.loadCatalog(folder, true)
        break
      }
      case 'defaultDirectory': await this.loadCatalog(null, true); break
      case 'invalidAsset': {
        if (this.config.pet === 'pink-fox') this.failed()
        else await this.select('pink-fox', true)
        break
      }
      case 'configure': {
        const { pet, ...rest } = request.patch
        if (Object.keys(rest).length) this.configure(rest)
        if (pet) await this.select(pet)
        break
      }
    }
  }

  private async loadCatalog(directory: string | null, save = false): Promise<void> {
    const version = ++this.loadVersion
    const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
    const files = await discoverPets(join(resources, 'pets'), directory)
    if (version !== this.loadVersion) return
    this.files = files
    this.config.petsDir = directory
    const selected = files.find(file => file.id === this.config.pet) ?? files.find(file => file.builtin)
    if (!selected) throw new Error('Missing built-in pet')
    const emptyFolder = directory !== null && !files.some(file => !file.builtin)
    await this.select(selected.id, emptyFolder || selected.id !== this.config.pet, save)
  }

  private async select(id: string, failed = false, save = true): Promise<void> {
    const entry = this.files.find(file => file.id === id)
    if (!entry) return
    const version = ++this.loadVersion
    try {
      const next = await loadPet(entry)
      if (version !== this.loadVersion) return
      this.config.pet = entry.id
      this.asset = next
      this.assetFormat = entry.format
      this.error = failed ? 'load' : null
      if (save) this.persist()
      this.publish(true)
    } catch (error) {
      if (version !== this.loadVersion) return
      if (entry.builtin) throw error
      await this.select('pink-fox', true, save)
    }
  }

  private configure(change: Partial<PetConfig>): void {
    if (this.disposed) return
    Object.assign(this.config, change)
    if (change.size !== undefined) {
      if (this.wayland) this.resizeWayland()
      else this.place(this.center)
    }
    if (change.wanderMode !== undefined) {
      this.destination = undefined
      this.chasing = false
      if (change.wanderMode === 'off') {
        this.vel = [0, 0]
        this.pushCursor(0, 0, 0, 0)
      } else {
        this.nextWalk = 0
        this.scheduleTick()
      }
    }
    if (change.enabled !== undefined || change.clickThrough !== undefined) {
      this.sync(this.available)
      this.input()
      this.shell.relabel()
    }
    this.persist()
    this.publish()
  }

  private persist(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      void this.preferences.save(this.config).catch(() => { this.error = 'save'; this.publish() })
    }, 180)
  }

  private state(includeAsset: boolean): PetRendererState {
    const { enabled: _enabled, petsDir, position: _position, affection, ...options } = this.config
    return { options, affection, customDirectory: petsDir !== null, catalog: this.files.map(({ directory: _dir, ...entry }) => entry),
      ...(includeAsset ? { asset: this.asset } : {}), assetFormat: this.assetFormat, layout: this.layout, mainActive: this.active,
      items: this.snapshot.items, scheduledCount: this.snapshot.scheduledCount, seen: [...this.seen.keys()],
      locale: this.shell.locale().id, wayland: this.wayland, error: this.error }
  }

  private publish(includeAsset = false): void {
    if (this.ready && this.rendererReady) this.window?.webContents.send(PET_IPC.stateChanged, this.state(includeAsset))
  }

  private status(snapshot: DesktopPetStatusSnapshot): void {
    if (this.disposed) return
    const previous = new Map(this.snapshot.items.map(item => [item.sessionId, item]))
    this.snapshot = snapshot
    const current = new Map(snapshot.items.map(item => [item.sessionId, item]))
    for (const [id, time] of this.seen) {
      const item = current.get(id)
      if (item?.state !== 'done' || item.updatedAt !== time) this.seen.delete(id)
    }
    this.publish()
    for (const [id, notice] of this.notices) {
      if (current.get(id)?.state !== previous.get(id)?.state) { notice.close(); this.notices.delete(id) }
    }
    if (!this.ready || !this.config.notifications || !Notification.isSupported()) return
    const m = this.shell.locale().messages
    for (const item of snapshot.items) {
      const old = previous.get(item.sessionId)
      if (item.state === old?.state && item.updatedAt === old.updatedAt) continue
      if (item.state !== 'blocked' && item.state !== 'error' && !(item.state === 'done' && !this.active)) continue
      if (item.state === old?.state && item.state !== 'done') continue
      const notice = new Notification({ title: `${m.petSession} ${item.title}`, body: m[petStatusKeys[item.state]], silent: !this.config.notificationSound })
      this.notices.get(item.sessionId)?.close()
      this.notices.set(item.sessionId, notice)
      notice.on('click', () => { if (this.notices.get(item.sessionId) === notice) this.focusSession(item.sessionId) })
      notice.on('close', () => { if (this.notices.get(item.sessionId) === notice) this.notices.delete(item.sessionId) })
      notice.show()
    }
  }

  private focusSession(id: string): void {
    const item = this.snapshot.items.find(row => row.sessionId === id)
    if (!this.available || !item) return
    if (item.state === 'done') this.seen.set(id, item.updatedAt)
    this.notices.get(id)?.close()
    this.shell.openSession(item.parentSessionId ?? id)
    this.publish()
  }

  private action(action: PetAction): void {
    if (this.disposed || !this.available) return
    this.pendingAction = action
    if (!this.config.enabled) this.configure({ enabled: true })
    this.flushAction()
  }

  private flushAction(): void {
    const action = this.pendingAction
    if (!this.ready || !this.rendererReady || !action) return
    this.pendingAction = undefined
    if (action === 'settings' || action === 'ask') {
      this.setSurface(action)
      this.window?.focus()
    }
    this.window?.webContents.send(PET_IPC.actionTrigger, action)
  }

  private startFetch(): void {
    if (this.disposed || !this.available || !this.window) return
    if (this.wayland) { this.action('fetch'); return }
    const [x, y] = this.center
    const area = screen.getDisplayNearestPoint({ x, y }).workArea
    const margin = Math.ceil(this.config.size / 2) + 36
    const leftSpace = x - (area.x + margin)
    const rightSpace = (area.x + area.width - margin) - x
    const dir = rightSpace >= leftSpace ? 1 : -1
    const dist = Math.min(Math.max(160, Math.max(leftSpace, rightSpace) * 0.62), 360)
    const tx = Math.round(Math.max(area.x + margin, Math.min(area.x + area.width - margin, x + dir * dist)))
    const ty = Math.round(Math.max(area.y + margin, Math.min(area.y + area.height - margin, y + (Math.random() - 0.5) * 140)))
    this.flinging = false
    this.destination = undefined
    this.fetchQuest = { phase: 'toss', origin: [x, y], target: [tx, ty], since: Date.now() }
    this.action('fetch')
    this.scheduleTick()
  }

  private contextMenu(): void {
    const w = this.window
    if (!w || this.menuOpen) return
    const m = this.shell.locale().messages
    const gazeSupported = Boolean(this.files.find(entry => entry.id === this.config.pet)?.gazeEnabled)
    const presets = [
      [84, m.petSmall], [112, m.petMedium], [152, m.petLarge], [200, m.petXLarge],
    ] as const
    const closestSize = presets.reduce((best, item) => (
      Math.abs(item[0] - this.config.size) < Math.abs(best[0] - this.config.size) ? item : best
    ), presets[1])[0]
    this.menuOpen = true
    Menu.buildFromTemplate([
      { label: m.petStroke, click: () => { this.action('stroke') } },
      { label: m.petFeed, click: () => { this.action('berry') } },
      { label: m.petFetch, click: () => { this.startFetch() } },
      { label: m.petTricks, submenu: [
        { label: m.petDance, click: () => { this.action('dance') } },
        { label: m.petSpin, click: () => { this.action('spin') } },
        { label: m.petCharm, click: () => { this.action('charm') } },
        { label: m.petNap, click: () => { this.action('nap') } },
      ] },
      { type: 'separator' },
      { label: m.petSize, submenu: presets.map(([px, label]) => ({
        label, type: 'radio' as const, checked: closestSize === px,
        click: () => { this.configure({ size: px }) },
      })) },
      { label: m.petWalk, enabled: !this.wayland, submenu: (['off', 'wander', 'follow'] as const).map((mode, i) => ({
        label: [m.petOff, m.petWander, m.petFollow][i] ?? m.petOff, type: 'radio' as const, checked: this.config.wanderMode === mode,
        click: () => { this.configure({ wanderMode: mode }) },
      })) },
      { label: m.petGaze, type: 'checkbox', enabled: gazeSupported, checked: this.config.gaze,
        click: () => { this.configure({ gaze: !this.config.gaze }) } },
      { label: m.petBubble, type: 'checkbox', checked: this.config.chatOpen,
        click: () => { this.configure({ chatOpen: !this.config.chatOpen }) } },
      { label: m.petAlerts, type: 'checkbox', checked: this.config.notifications,
        click: () => { this.configure({ notifications: !this.config.notifications }) } },
      { label: m.petSound, type: 'checkbox', enabled: this.config.notifications, checked: this.config.notificationSound,
        click: () => { this.configure({ notificationSound: !this.config.notificationSound }) } },
      { label: m.petReset, enabled: !this.wayland, click: () => { void this.handle({ kind: 'resetPosition' }) } },
      { type: 'separator' },
      { label: m.petAsk, click: () => { this.action('ask') } },
      { label: m.openApplication, click: () => { this.shell.focus() } },
      { type: 'separator' }, ...this.menu(),
    ]).popup({ window: w, callback: () => { this.menuOpen = false } })
  }

  private get panel(): boolean { return this.surface === 'settings' || this.surface === 'ask' }

  private setSurface(surface: PetSurface): void {
    if (this.surface === surface) return
    this.surface = surface
    if (this.wayland) {
      this.resizeWayland()
      this.publish()
    }
    this.input()
  }

  private resizeWayland(): void {
    const { bounds, layout } = waylandPet(this.config.size, this.surface)
    this.layout = layout
    if (bounds.width === this.bounds.width && bounds.height === this.bounds.height) return
    this.bounds = bounds
    this.window?.setSize(bounds.width, bounds.height, false)
  }

  private input(): void {
    const ignore = !this.panel && (this.config.clickThrough || (!this.capture && !this.dragging && !this.wayland))
    this.window?.setIgnoreMouseEvents(ignore, { forward: true })
  }

  private readonly reposition = (): void => { if (this.window) this.place(this.center) }

  private place(position: [number, number] | null): void {
    if (!this.window || this.wayland) return
    const point = position && { x: position[0], y: position[1] }
    const display = point ? screen.getDisplayNearestPoint(point) : screen.getPrimaryDisplay()
    const next = placePet(position, display.workArea, this.config.size, this.dragging)
    this.center = next.center
    this.pos = [next.center[0], next.center[1]]
    this.window.setPosition(next.left, next.top, false)
    const last = this.layout
    this.layout = next.layout
    if (last.x !== next.layout.x || last.y !== next.layout.y || last.below !== next.layout.below) this.publish()
  }

  private pushCursor(
    vx: number,
    vy: number,
    speed: number,
    motion: number,
    point?: { x: number; y: number },
    extra?: { fetchPhase?: 'toss' | 'chase' | 'catch' | 'return'; toyX?: number; toyY?: number },
  ): void {
    const w = this.window
    if (!w || this.wayland || !this.ready || !this.rendererReady) return
    const cursor = point ?? screen.getCursorScreenPoint()
    const bounds = w.getBounds()
    const x = cursor.x - bounds.x
    const y = cursor.y - bounds.y
    const rvx = Math.round(vx)
    const rvy = Math.round(vy)
    const rspeed = Math.round(speed * 100) / 100
    const toyX = extra?.toyX !== undefined ? Math.round(extra.toyX) : undefined
    const toyY = extra?.toyY !== undefined ? Math.round(extra.toyY) : undefined
    const fetchPhase = extra?.fetchPhase
    if (x === this.lastCursor?.x && y === this.lastCursor.y && motion === this.lastCursor.motion
      && rvx === this.lastCursor.vx && rvy === this.lastCursor.vy && rspeed === this.lastCursor.speed
      && this.dragging === Boolean(this.lastCursor.dragging) && this.flinging === Boolean(this.lastCursor.flinging)
      && fetchPhase === this.lastCursor.fetchPhase && toyX === this.lastCursor.toyX && toyY === this.lastCursor.toyY) return
    this.lastCursor = {
      x, y, motion, vx: rvx, vy: rvy, speed: rspeed, dragging: this.dragging, flinging: this.flinging,
      ...(fetchPhase ? { fetchPhase } : {}),
      ...(toyX !== undefined ? { toyX } : {}),
      ...(toyY !== undefined ? { toyY } : {}),
    }
    w.webContents.send(PET_IPC.cursorUpdate, this.lastCursor)
  }

  // Smooth 60fps cursor-anchored dragging, fling inertia, desktop toy fetch and eased walk/follow velocity.
  private tick(): void {
    const w = this.window
    if (!w || this.wayland || !w.isVisible() || this.panel || this.menuOpen) return
    if (!this.dragging && !this.flinging && !this.fetchQuest && this.config.clickThrough
      && !this.config.gaze && this.config.wanderMode === 'off') return
    const now = Date.now()
    const dt = this.lastTickAt > 0 ? Math.min(0.05, Math.max(0.008, (now - this.lastTickAt) / 1000)) : 0.016
    this.lastTickAt = now
    const cursor = screen.getCursorScreenPoint()

    // Main-process cursor-anchored drag: zero DPI drift, real inertia velocity.
    if (this.dragging && this.dragOffset) {
      const [prevX, prevY] = this.pos
      const nextX = cursor.x + this.dragOffset[0]
      const nextY = cursor.y + this.dragOffset[1]
      const instantVx = (nextX - prevX) / dt
      const instantVy = (nextY - prevY) / dt
      this.vel = [this.vel[0] * 0.5 + instantVx * 0.5, this.vel[1] * 0.5 + instantVy * 0.5]
      this.place([Math.round(nextX), Math.round(nextY)])
      const dragSpeed = Math.min(1, Math.hypot(this.vel[0], this.vel[1]) / 520)
      const motion = Math.abs(this.vel[0]) > 25 ? Math.sign(this.vel[0]) : 0
      this.pushCursor(this.vel[0], this.vel[1], dragSpeed, motion, cursor)
      return
    }
    if (this.dragging) return

    // Fling inertia glide with smooth friction & display workArea wall bounce!
    if (this.flinging) {
      const friction = Math.exp(-4.2 * dt)
      this.vel = [this.vel[0] * friction, this.vel[1] * friction]
      const nextX = this.pos[0] + this.vel[0] * dt
      const nextY = this.pos[1] + this.vel[1] * dt
      this.place([Math.round(nextX), Math.round(nextY)])
      if (this.center[0] !== Math.round(nextX)) this.vel[0] = -this.vel[0] * 0.55
      else this.pos[0] = nextX
      if (this.center[1] !== Math.round(nextY)) this.vel[1] = -this.vel[1] * 0.55
      else this.pos[1] = nextY
      const spd = Math.hypot(this.vel[0], this.vel[1])
      if (spd < 32) {
        this.flinging = false
        this.vel = [0, 0]
        this.nextWalk = now + 2600
        this.configure({ position: this.center })
        this.pushCursor(0, 0, 0, 0, cursor)
      } else {
        const motion = Math.abs(this.vel[0]) > 20 ? Math.sign(this.vel[0]) : 0
        this.pushCursor(this.vel[0], this.vel[1], Math.min(1, spd / 520), motion, cursor)
      }
      return
    }

    // Desktop-wide 3D toy fetch quest: toss -> sprint chase -> leap catch -> trot return!
    if (this.fetchQuest) {
      const q = this.fetchQuest
      const elapsed = now - q.since
      if (q.phase === 'toss') {
        const t = Math.min(1, elapsed / 420)
        const tx = (q.target[0] - this.pos[0]) * t
        const ty = (q.target[1] - this.pos[1]) * t
        if (elapsed >= 420) { q.phase = 'chase'; q.since = now }
        this.pushCursor(tx, ty, 0, 0, cursor, { fetchPhase: 'toss', toyX: tx, toyY: ty })
        return
      }
      if (q.phase === 'catch') {
        this.vel = [0, 0]
        if (elapsed >= 460) { q.phase = 'return'; q.since = now }
        this.pushCursor(0, 0, 0, 0, cursor, { fetchPhase: 'catch', toyX: 0, toyY: 0 })
        return
      }
      const goal = q.phase === 'chase' ? q.target : q.origin
      const maxFetchSpeed = q.phase === 'chase' ? 310 : 230
      const dx = goal[0] - this.pos[0]
      const dy = goal[1] - this.pos[1]
      const dist = Math.hypot(dx, dy)
      if (dist <= 22 || elapsed > 5500) {
        if (q.phase === 'chase') {
          q.phase = 'catch'
          q.since = now
          this.vel = [0, 0]
          this.pushCursor(0, 0, 0, 0, cursor, { fetchPhase: 'catch', toyX: 0, toyY: 0 })
        } else {
          this.fetchQuest = undefined
          this.vel = [0, 0]
          this.nextWalk = now + 2600
          this.configure({ affection: Math.min(9999, this.config.affection + 1), position: this.center })
          this.pushCursor(0, 0, 0, 0, cursor)
        }
        return
      }
      const ramp = Math.min(1, Math.max(0.4, dist / 100))
      const desiredVx = (dx / dist) * maxFetchSpeed * ramp
      const desiredVy = (dy / dist) * maxFetchSpeed * ramp
      const smoothing = 1 - Math.exp(-12 * dt)
      this.vel[0] += (desiredVx - this.vel[0]) * smoothing
      this.vel[1] += (desiredVy - this.vel[1]) * smoothing
      const nextX = this.pos[0] + this.vel[0] * dt
      const nextY = this.pos[1] + this.vel[1] * dt
      this.place([Math.round(nextX), Math.round(nextY)])
      if (this.center[0] === Math.round(nextX)) this.pos[0] = nextX
      if (this.center[1] === Math.round(nextY)) this.pos[1] = nextY
      const spd = Math.min(1, Math.hypot(this.vel[0], this.vel[1]) / maxFetchSpeed)
      const motion = Math.abs(this.vel[0]) > 14 ? Math.sign(this.vel[0]) : (this.lastCursor?.motion || 1)
      const toyX = q.phase === 'chase' ? q.target[0] - this.pos[0] : 0
      const toyY = q.phase === 'chase' ? q.target[1] - this.pos[1] : 0
      this.pushCursor(this.vel[0], this.vel[1], spd, motion, cursor, { fetchPhase: q.phase, toyX, toyY })
      return
    }

    let desiredVx = 0
    let desiredVy = 0
    const follow = this.config.wanderMode === 'follow'
    const maxSpeed = follow ? 260 : 95
    const canMove = this.config.wanderMode !== 'off' && now > this.nextWalk
      && this.snapshot.items.every(item => item.state === 'idle' || item.state === 'done')

    if (canMove) {
      const [x, y] = this.pos
      if (follow) {
        this.destination = [cursor.x, cursor.y]
        const stopDist = this.config.size * 0.55 + 24
        const startDist = stopDist + 24
        const dx = this.destination[0] - x
        const dy = this.destination[1] - y
        const dist = Math.hypot(dx, dy)
        if (!this.chasing && dist > startDist) this.chasing = true
        else if (this.chasing && dist <= stopDist) this.chasing = false
        if (this.chasing && dist > 1) {
          // Smooth ramp: sprint when far, gentle jog as the fox arrives beside the pointer.
          const ramp = Math.min(1, Math.max(0.28, (dist - stopDist) / 150))
          desiredVx = (dx / dist) * maxSpeed * ramp
          desiredVy = (dy / dist) * maxSpeed * ramp
        }
      } else {
        if (!this.destination) {
          const area = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea
          const margin = Math.ceil(this.config.size / 2) + 28
          this.destination = [
            Math.round(area.x + margin + Math.random() * Math.max(10, area.width - margin * 2)),
            Math.round(area.y + margin + Math.random() * Math.max(10, area.height - margin * 2)),
          ]
        }
        const dx = this.destination[0] - x
        const dy = this.destination[1] - y
        const dist = Math.hypot(dx, dy)
        if (dist > 14) {
          const ramp = Math.min(1, Math.max(0.35, dist / 90))
          desiredVx = (dx / dist) * maxSpeed * ramp
          desiredVy = (dy / dist) * maxSpeed * ramp
        } else {
          this.nextWalk = now + 5200 + Math.random() * 3500
          this.destination = undefined
        }
      }
    } else {
      this.chasing = false
    }

    // Smooth acceleration & braking so running transitions naturally into idle.
    const smoothing = 1 - Math.exp(-10 * dt)
    this.vel[0] += (desiredVx - this.vel[0]) * smoothing
    this.vel[1] += (desiredVy - this.vel[1]) * smoothing
    if (Math.hypot(this.vel[0], this.vel[1]) < 4 && desiredVx === 0 && desiredVy === 0) {
      this.vel = [0, 0]
    }

    let speed = Math.min(1, Math.hypot(this.vel[0], this.vel[1]) / maxSpeed)
    let motion = 0
    if (speed > 0.04) {
      const nextX = this.pos[0] + this.vel[0] * dt
      const nextY = this.pos[1] + this.vel[1] * dt
      const prevCenter = this.center
      this.place([Math.round(nextX), Math.round(nextY)])
      // Preserve sub-pixel progress unless clamped at screen edge.
      if (this.center[0] === Math.round(nextX)) this.pos[0] = nextX
      if (this.center[1] === Math.round(nextY)) this.pos[1] = nextY
      const moved = this.center[0] !== prevCenter[0] || this.center[1] !== prevCenter[1]
      if (!moved && Math.hypot(nextX - prevCenter[0], nextY - prevCenter[1]) >= 2) {
        // Blocked by screen edge during wander: pick a fresh destination next time.
        if (!follow) { this.destination = undefined; this.nextWalk = now + 2200 }
        this.vel = [0, 0]
        speed = 0
      } else {
        motion = Math.abs(this.vel[0]) > 14 ? Math.sign(this.vel[0]) : (this.lastCursor?.motion || 1)
      }
    }

    this.pushCursor(this.vel[0], this.vel[1], speed, motion, cursor)
  }

  /** Destroy the auxiliary window, remove listeners and flush pending local preferences. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.available = false
    this.close()
    ipcMain.removeHandler(PET_IPC.getState)
    ipcMain.off(PET_IPC.request, this.receive)
    screen.off('display-added', this.reposition)
    screen.off('display-removed', this.reposition)
    screen.off('display-metrics-changed', this.reposition)
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      await this.preferences.save(this.config)
    }
    await this.preferences.drain()
  }
}
