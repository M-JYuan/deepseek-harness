/** Desktop companion lifecycle, native input, shell actions and private status projection. */
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, screen } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import type { DesktopPetStatusSnapshot } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopLocale } from '../locale.ts'
import { PET_IPC, type PetAction, type PetConfig, type PetCursor, type PetLayout, type PetRendererState, type PetRequest, type PetSurface } from '../pet-ipc.ts'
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
  private loadVersion = 0
  private available = false
  private active = false
  private disposed = false
  private error: PetRendererState['error'] = null
  private frame: ReturnType<typeof setInterval> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private center: [number, number] = [0, 0]
  private layout: PetLayout = { x: 172, y: 235, below: false }
  private capture = false
  private surface: PetSurface = 'pet'
  private bounds = PET_WINDOW
  private dragging = false
  private dragTarget: [number, number] | undefined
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
        if (!this.wayland) this.frame = setInterval(() => { this.tick() }, 60)
      }).catch(() => { if (this.window === w) this.failed() })
    } catch { this.failed() }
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
    clearInterval(this.frame)
    this.ready = this.rendererReady = this.dragging = this.capture = this.menuOpen = false
    this.surface = 'pet'
    this.lastCursor = this.pendingAction = this.destination = this.dragTarget = undefined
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
      case 'drag': {
        if (this.wayland) break
        this.dragging = true
        this.input()
        const [x, y] = this.dragTarget ?? this.center
        this.dragTarget = [x + request.dx, y + request.dy]
        this.place(this.dragTarget)
        break
      }
      case 'savePosition': {
        if (this.wayland) break
        this.dragging = false
        this.dragTarget = undefined
        this.input()
        this.nextWalk = Date.now() + 3000
        this.configure({ position: this.center })
        break
      }
      case 'resetPosition':
        if (!this.wayland) { this.place(null); this.configure({ position: null }) }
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
    if (change.wanderMode !== undefined) this.destination = undefined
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
      ...(includeAsset ? { asset: this.asset } : {}), layout: this.layout, mainActive: this.active,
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

  private contextMenu(): void {
    const w = this.window
    if (!w || this.menuOpen) return
    const m = this.shell.locale().messages
    this.menuOpen = true
    Menu.buildFromTemplate([
      { label: m.petStroke, click: () => { this.action('stroke') } },
      { label: m.petFeed, click: () => { this.action('berry') } },
      { type: 'separator' },
      { label: m.petAsk, click: () => { this.action('ask') } },
      { label: m.openApplication, click: () => { this.shell.focus() } },
      { label: m.petBubble, type: 'checkbox', checked: this.config.chatOpen, click: () => { this.configure({ chatOpen: !this.config.chatOpen }) } },
      { label: m.petWalk, enabled: !this.wayland, submenu: (['off', 'wander', 'follow'] as const).map((mode, i) => ({
        label: [m.petOff, m.petWander, m.petFollow][i] ?? m.petOff, type: 'radio' as const, checked: this.config.wanderMode === mode,
        click: () => { this.configure({ wanderMode: mode }) },
      })) },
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
    this.window.setPosition(next.left, next.top, false)
    const last = this.layout
    this.layout = next.layout
    if (last.x !== next.layout.x || last.y !== next.layout.y || last.below !== next.layout.below) this.publish()
  }

  // Linux has no forward:true mouse move support. Sample only the local pointer, never record it.
  private tick(): void {
    const w = this.window
    if (!w || this.wayland || !w.isVisible() || this.panel || this.menuOpen || this.dragging) return
    if (this.config.clickThrough && !this.config.gaze && this.config.wanderMode === 'off') return
    const now = Date.now()
    const cursor = screen.getCursorScreenPoint()
    let motion = 0
    if (this.config.wanderMode !== 'off' && !this.capture && now > this.nextWalk && this.snapshot.items.every(item => item.state === 'idle' || item.state === 'done')) {
      const [x, y] = this.center
      if (this.config.wanderMode === 'follow') this.destination = [cursor.x, cursor.y]
      else if (!this.destination) {
        const area = screen.getDisplayNearestPoint({ x, y }).workArea
        this.destination = [Math.round(area.x + Math.random() * area.width), Math.round(area.y + Math.random() * area.height)]
      }
      const dx = this.destination[0] - x
      const dy = this.destination[1] - y
      const distance = Math.hypot(dx, dy)
      const follow = this.config.wanderMode === 'follow'
      if (distance > (follow ? this.config.size * 0.65 + 14 : 12)) {
        const step = follow ? 9 : 4
        this.place([Math.round(x + step * dx / distance), Math.round(y + step * dy / distance)])
        if (this.center[0] !== x || this.center[1] !== y) motion = Math.sign(dx) || 1
      }
      if (!motion && !follow) { this.nextWalk = now + 6000; this.destination = undefined }
    }
    const bounds = w.getBounds()
    const x = cursor.x - bounds.x
    const y = cursor.y - bounds.y
    if (x === this.lastCursor?.x && y === this.lastCursor.y && motion === this.lastCursor.motion) return
    this.lastCursor = { x, y, motion }
    w.webContents.send(PET_IPC.cursorUpdate, this.lastCursor)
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
