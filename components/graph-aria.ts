// The graph library's own words (zoom buttons, the keyboard hints a screen
// reader speaks) in the reader's language: its defaults are English only.
import { $t } from "@/i18n";
import type { AriaLabelConfig } from "@xyflow/react";

export function graphAriaLabels(): Partial<AriaLabelConfig> {
  // The library passes the arrow key's direction as an English word.
  const DIRECTION: Record<string, string> = {
    left: $t("components.graph-aria.left"),
    right: $t("components.graph-aria.right"),
    up: $t("components.graph-aria.up"),
    down: $t("components.graph-aria.down"),
  };
  return {
    "node.a11yDescription.default": $t("components.graph-aria.nodeDefault"),
    "node.a11yDescription.keyboardDisabled": $t("components.graph-aria.nodeKeyboard"),
    "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }: { direction: string; x: number; y: number }) =>
      $t("components.graph-aria.nodeMoved", { direction: DIRECTION[direction] ?? direction, x: String(x), y: String(y) }),
    "edge.a11yDescription.default": $t("components.graph-aria.edgeDefault"),
    "controls.ariaLabel": $t("components.graph-aria.controls"),
    "controls.zoomIn.ariaLabel": $t("components.graph-aria.zoomIn"),
    "controls.zoomOut.ariaLabel": $t("components.graph-aria.zoomOut"),
    "controls.fitView.ariaLabel": $t("components.graph-aria.fitView"),
    "controls.interactive.ariaLabel": $t("components.graph-aria.interactive"),
    "minimap.ariaLabel": $t("components.graph-aria.minimap"),
    "handle.ariaLabel": $t("components.graph-aria.handle"),
  };
}
