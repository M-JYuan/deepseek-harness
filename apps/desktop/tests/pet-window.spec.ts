/** Synthetic Electron lifecycle; no desktop, pointer or user preferences are accessed. */
import { afterEach, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { PET_IPC, type PetRendererState } from '../src/pet-ipc.ts'
import { PetPreferences } from '../src/pet/config.ts'
import { DesktopPetController } from '../src/pet/controller.ts'
import { PET_WINDOW, waylandPet } from '../src/pet/position.ts'

const native = vi.hoisted(() => {
  type Sender = { sender: object; senderFrame: object }
  const ipcMain = {
    handle: vi.fn<(name: string, handler: (event: Sender) => PetRendererState) => void>(), removeHandler: vi.fn(),
    on: vi.fn<(name: string, handler: (event: Sender, request: unknown) => void) => void>(), off: vi.fn(),
  }
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
  const screen = {
    on: vi.fn(), off: vi.fn(), getPrimaryDisplay: vi.fn(() => display), getDisplayNearestPoint: vi.fn(() => display),
    getCursorScreenPoint: vi.fn(() => ({ x: 8, y: 7 })),
  }
  const windows: Window[] = []
  class Window {
    readonly webContents = { mainFrame: {}, on: vi.fn(), send: vi.fn(), setWindowOpenHandler: vi.fn() }
    readonly event = { sender: this.webContents, senderFrame: this.webContents.mainFrame }
    readonly started = Promise.withResolvers<undefined>()
    readonly loaded = Promise.withResolvers<undefined>()
    readonly focus = vi.fn()
    readonly showInactive = vi.fn()
    readonly setIgnoreMouseEvents = vi.fn()
    readonly setPosition = vi.fn()
    readonly setSize = vi.fn()
    readonly getBounds = vi.fn(() => ({ x: 0, y: 0 }))
    constructor(readonly options: { width: number; height: number }) { windows.push(this) }
    loadFile() { this.started.resolve(undefined); return this.loaded.promise }
    async finish() { this.loaded.resolve(undefined); await this.loaded.promise }
    initial(event = this.event) { return ipcMain.handle.mock.calls[0]![1](event) }
    request(message: unknown) { ipcMain.on.mock.calls[0]![1](this.event, message) }
    get actions() { return this.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.actionTrigger) }
    on() {}
    setMenu() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    isVisible() { return true }
    isDestroyed() { return false }
    destroy() {}
  }
  const menuBuild = vi.fn<(items: unknown[]) => { popup: (opts?: { callback?: () => void }) => void }>(
    () => ({ popup: vi.fn((opts?: { callback?: () => void }) => { opts?.callback?.() }) }),
  )
  return { windows, Window, screen, ipcMain, menuBuild, ozone: vi.fn(() => 'wayland') }
})
vi.mock('electron', () => ({
  BrowserWindow: native.Window, screen: native.screen, ipcMain: native.ipcMain,
  Menu: { buildFromTemplate: native.menuBuild },
  app: { getPath: () => 'fake', getAppPath: () => 'fake', commandLine: { getSwitchValue: native.ozone } },
}))
vi.mock('../src/pet/loader.ts', () => ({
  discoverPets: async () => [{ id: 'pink-fox', displayName: '玲娜贝儿', builtin: true, gazeEnabled: true, format: 'builtin-3d' }],
  loadPet: async () => 'atlas',
}))

let controller: DesktopPetController | undefined
async function fixture(enabled = true, ozone = 'wayland', platform = 'linux') {
  vi.useFakeTimers()
  vi.stubGlobal('process', { ...process, platform })
  native.ozone.mockReturnValue(ozone)
  vi.spyOn(PetPreferences.prototype, 'read').mockResolvedValue({
    enabled, petsDir: null, pet: 'pink-fox', position: [400, 500], size: 112, affection: 0, gaze: true,
    chatOpen: true, chatOpacity: 0.78, notifications: false, notificationSound: false, clickThrough: false, wanderMode: 'off',
  })
  vi.spyOn(PetPreferences.prototype, 'save').mockResolvedValue(undefined)
  controller = new DesktopPetController({
    locale: () => resolveDesktopLocale('en'), focus: vi.fn(), relabel: vi.fn(), draft: vi.fn(), openSession: vi.fn(),
  })
  await controller.initialize()
  controller.sync(true)
  const settings = controller.menu()[2]!.click as () => void
  if (!enabled) {
    expect(native.windows).toHaveLength(0)
    settings()
  }
  const w = native.windows[0]!
  await w.started.promise
  return { w, settings }
}

afterEach(async () => {
  await controller?.dispose()
  controller = undefined
  native.windows.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it.each(['loadFile', 'initial'])('delivers hidden-pet settings exactly once with %s first', async (first) => {
  const { w } = await fixture(false)
  if (first === 'loadFile') {
    await w.finish()
    expect(() => w.initial({ ...w.event, senderFrame: {} })).toThrow('Invalid desktop pet sender')
  } else w.initial()
  expect(w.actions).toEqual([])
  expect(w.focus).not.toHaveBeenCalled()
  if (first === 'loadFile') w.initial()
  else await w.finish()
  expect(w.initial().asset).toBe('atlas')
  expect(w.actions).toEqual([[PET_IPC.actionTrigger, 'settings']])
  expect(w.focus).toHaveBeenCalledOnce()
  expect(w.setSize).toHaveBeenCalledExactlyOnceWith(328, 406, false)
  w.request({ kind: 'surface', surface: 'settings' })
  expect(w.setSize).toHaveBeenCalledOnce()
})

it('does not carry renderer readiness across a hide and reopen', async () => {
  const { w: old, settings } = await fixture()
  old.initial()
  await old.finish()
  old.request({ kind: 'hide' })
  settings()
  const next = native.windows[1]!
  await next.started.promise
  await next.finish()
  expect(() => old.initial()).toThrow('Invalid desktop pet sender')
  expect(next.actions).toEqual([])
  next.initial()
  expect(next.actions).toEqual([[PET_IPC.actionTrigger, 'settings']])
})

it('fits local controls without global pointer/position reads or resize feedback on Wayland', async () => {
  const { w } = await fixture()
  await w.finish()
  expect(w.options).toMatchObject({ width: 108, height: 126 })
  expect(w.initial().layout).toEqual({ x: 54, y: 58, below: false })
  w.request({ kind: 'surface', surface: 'settings', width: 9999 })
  w.request({ kind: 'surface', surface: 'unknown' })
  expect(w.setSize).not.toHaveBeenCalled()
  for (const surface of ['bubble', 'bubble', 'ask', 'settings']) w.request({ kind: 'surface', surface })
  w.request({ kind: 'configure', patch: { size: 240 } })
  w.request({ kind: 'surface', surface: 'pet' })
  expect(w.setSize.mock.calls).toEqual([[288, 200, false], [328, 406, false], [226, 254, false]])
  expect(w.initial().layout).toEqual({ x: 113, y: 122, below: false })
  w.request({ kind: 'drag', dx: 10, dy: 20 })
  w.request({ kind: 'resetPosition' })
  vi.advanceTimersByTime(300)
  expect(w.setPosition).not.toHaveBeenCalled()
  expect(w.getBounds).not.toHaveBeenCalled()
  expect(native.screen.getPrimaryDisplay).not.toHaveBeenCalled()
  expect(native.screen.getDisplayNearestPoint).not.toHaveBeenCalled()
  expect(native.screen.getCursorScreenPoint).not.toHaveBeenCalled()
})

it.each([64, 113, 240])('keeps the handle and controls inside the surface at %ipx', (size) => {
  for (const surface of ['pet', 'ask', 'bubble', 'settings'] as const) {
    const { bounds, layout } = waylandPet(size, surface)
    expect(layout.y + size / 2 + 10).toBeLessThanOrEqual(bounds.height)
    expect(layout.x).toBe(bounds.width / 2)
    if (surface === 'settings') expect(layout.y + size / 2 - 5).toBeGreaterThanOrEqual(4 + 384)
    else if (surface === 'pet') expect(layout.y - size / 2).toBe(2)
    else expect(layout.y - size / 2).toBeGreaterThanOrEqual(4 + 64 + 7)
  }
})

it.each(['linux', 'darwin', 'win32'])('retains positioning and mouse passthrough on %s outside Wayland', async (platform) => {
  const { w } = await fixture(true, 'x11', platform)
  w.initial()
  await w.finish()
  expect(w.options).toMatchObject(PET_WINDOW)
  expect(w.setPosition).toHaveBeenCalledOnce()
  expect(w.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true })
  w.request({ kind: 'surface', surface: 'bubble' })
  vi.advanceTimersByTime(65)
  expect(native.screen.getCursorScreenPoint).toHaveBeenCalledOnce()
  w.request({ kind: 'surface', surface: 'ask' })
  expect(w.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true })
  expect(w.setSize).not.toHaveBeenCalled()
})

it('emits smooth running velocity in follow mode and anchors dragStart to cursor', async () => {
  const { w } = await fixture(true, 'x11', 'linux')
  w.initial()
  await w.finish()
  w.request({ kind: 'configure', patch: { wanderMode: 'follow' } })
  native.screen.getCursorScreenPoint.mockReturnValue({ x: 960, y: 500 })
  vi.advanceTimersByTime(160)
  const cursorCalls = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate)
  const lastMove = cursorCalls.at(-1)?.[1] as { motion: number; vx: number; speed: number } | undefined
  expect(lastMove).toBeDefined()
  expect(lastMove?.motion).toBe(1)
  expect(lastMove?.vx ?? 0).toBeGreaterThan(20)
  expect(lastMove?.speed ?? 0).toBeGreaterThan(0.08)

  // Cursor-anchored drag tracks pointer motion, flings smoothly on fast release, then settles cleanly.
  native.screen.getCursorScreenPoint.mockReturnValue({ x: 500, y: 500 })
  w.request({ kind: 'dragStart' })
  native.screen.getCursorScreenPoint.mockReturnValue({ x: 620, y: 540 })
  vi.advanceTimersByTime(40)
  const dragUpdate = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate).at(-1)?.[1] as
    { dragging?: boolean; vx: number } | undefined
  expect(dragUpdate?.dragging).toBe(true)
  expect(dragUpdate?.vx ?? 0).toBeGreaterThan(0)
  w.request({ kind: 'savePosition' })
  const flung = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate).at(-1)?.[1] as
    { dragging?: boolean; flinging?: boolean; speed: number } | undefined
  expect(flung?.dragging).toBe(false)
  expect(flung?.flinging).toBe(true)
  vi.advanceTimersByTime(1400)
  const settled = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate).at(-1)?.[1] as
    { dragging?: boolean; flinging?: boolean; speed: number } | undefined
  expect(settled?.flinging).toBe(false)
  expect(settled?.speed).toBe(0)
})

it('runs desktop toy fetch quest and exposes tricks and quick settings in right-click menu', async () => {
  const { w } = await fixture(true, 'x11', 'linux')
  w.initial()
  await w.finish()
  w.request({ kind: 'menu' })
  const template = native.menuBuild.mock.calls[0]?.[0] as Array<{ label?: string; submenu?: Array<{ label?: string }> }> | undefined
  const labels = (template ?? []).map(item => item.label).filter(Boolean)
  expect(labels).toEqual(expect.arrayContaining([
    'Pat head', 'Give a berry', 'Toss a toy', 'Play tricks',
    'Size', 'Movement', 'Watch pointer', 'Status bubble', 'Notifications', 'Alert sound', 'Reset position',
  ]))
  const tricks = template?.find(item => item.label === 'Play tricks')?.submenu?.map(item => item.label)
  expect(tricks).toEqual(['Dance', 'Spin around', 'Send love', 'Take a nap'])

  w.request({ kind: 'fetch' })
  expect(w.actions.at(-1)).toEqual([PET_IPC.actionTrigger, 'fetch'])
  vi.advanceTimersByTime(200)
  const toss = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate).at(-1)?.[1] as
    { fetchPhase?: string } | undefined
  expect(toss?.fetchPhase).toBe('toss')
  vi.advanceTimersByTime(350)
  const chase = w.webContents.send.mock.calls.filter(([name]) => name === PET_IPC.cursorUpdate).at(-1)?.[1] as
    { fetchPhase?: string; speed: number } | undefined
  expect(chase?.fetchPhase).toBe('chase')
  expect(chase?.speed ?? 0).toBeGreaterThan(0.1)
  vi.advanceTimersByTime(5000)
  expect(w.initial().affection).toBe(1)
})
