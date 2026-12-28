import { closeTerrain } from '../../state/terrain'
import { closeBuilder } from './buildInWorker'

/** Stops all work on ground. For the screen that shows the views, as it goes away; the next one's starts again by itself. */
export function closeGround(): void {
  closeTerrain()
  closeBuilder()
}
