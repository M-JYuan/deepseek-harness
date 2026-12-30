/** Standalone companion entry point. Subscribe before initial state to avoid losing a tray action on cold start. */
import { createRoot } from 'react-dom/client'
import { PetApp } from './PetApp.tsx'
import type { PetWindowBridge } from '../../pet-ipc.ts'
import './pet.css'

const bridge = (window as Window & typeof globalThis & { dshDesktopPet: PetWindowBridge }).dshDesktopPet
const root = document.getElementById('root')
if (root) createRoot(root).render(<PetApp bridge={bridge} />)
