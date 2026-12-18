import { css, html } from 'lit';
import { t } from '../common/Localization';
import type { PlanCanvas } from './plan-canvas';
import { toolbarButton } from './viewer-toolbar';

export const planDiagramControlsStyles = css`
  .diagram-controls {
    position: fixed; z-index: 10; left: 50%; bottom: max(0.75rem, env(safe-area-inset-bottom));
    transform: translateX(-50%); display: flex; flex-wrap: wrap; align-items: center;
    justify-content: center; gap: 0.5rem; max-width: calc(100% - 1rem); min-height: 3rem;
    box-sizing: border-box; padding: 0.375rem 0.75rem;
    background: var(--background-alt, #fafafa); border: 1px solid var(--border, #ddd);
    border-radius: 0.5rem; box-shadow: 0 2px 8px rgb(0 0 0 / 15%);
  }
  .diagram-controls output { min-width: 4ch; text-align: center; font-variant-numeric: tabular-nums; }
`;

export function planDiagramControls(zoom: number, ready: boolean, getCanvas: () => PlanCanvas | null) {
  return html`
    <div class="diagram-controls" role="group" aria-label=${t('plan-diagram', 'Diagram')}>
      ${toolbarButton(t('zoom-in', 'Zoom in'), () => getCanvas()?.zoomBy(1.25), {
        disabled: !ready || zoom >= 4, icon: html`+`,
      })}
      ${toolbarButton(t('zoom-out', 'Zoom out'), () => getCanvas()?.zoomBy(0.8), {
        disabled: !ready || zoom <= 0.25, icon: html`-`,
      })}
      <output aria-live="polite" aria-atomic="true">${Math.round(zoom * 100)}%</output>
      ${toolbarButton(t('reset', 'Reset'), () => getCanvas()?.reset(), { disabled: !ready })}
      ${toolbarButton(t('plan-fit', 'Fit diagram'), () => getCanvas()?.fit(), { disabled: !ready })}
    </div>
  `;
}
