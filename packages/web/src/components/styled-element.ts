import { LitElement, type CSSResultGroup } from 'lit';
import { componentStyles } from './component-styles';

export class StyledLitElement extends LitElement {
  protected static finalizeStyles(styles?: CSSResultGroup) {
    // Apply shared chrome after local styles, even when a subclass replaces styles.
    return super.finalizeStyles([styles ?? [], componentStyles]);
  }
}
