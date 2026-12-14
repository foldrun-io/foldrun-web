"use client";

// "Add behavior": the card picker. Every behavior an agent line can have,
// by what it does, in four sections and a fifth kept shut ("More options")
// until opened or matched by a search. Found by its name, its help or an
// alias (router, fan-out, verify… and their Persian words). Choosing one
// that is set opens its fields; one that is not adds it.

import { $t, localized } from "@/i18n";
import { useState } from "react";
import { Plus } from "lucide-react";
import { buttonVariants } from "@foldrun/ui/react/button";
import { Popover, PopoverContent, PopoverTrigger } from "@foldrun/ui/react/popover";
import { BEHAVIORS, BEHAVIOR_SECTIONS, type BehaviorId } from "@/components/agent-rules-model";
import { PickerPanel, type PickerSection } from "./picker-panel";

export const BEHAVIOR_LABEL = localized<Record<BehaviorId, string>>(() => ({
  when: $t("workspace.flows-behaviors.when"),
  route: $t("workspace.flows-behaviors.route"),
  repeat: $t("workspace.flows-behaviors.repeat"),
  each: $t("workspace.flows-behaviors.each"),
  check: $t("workspace.flows-behaviors.check"),
  retry: $t("workspace.flows-behaviors.retry"),
  onFail: $t("workspace.flows-behaviors.onFail"),
  optional: $t("workspace.flows-behaviors.optional"),
  approve: $t("workspace.flows-behaviors.approve"),
  ask: $t("workspace.flows-behaviors.ask"),
  wait: $t("workspace.flows-behaviors.wait"),
  limits: $t("workspace.flows-behaviors.limits"),
  model: $t("workspace.flows-behaviors.model"),
  inputs: $t("workspace.flows-behaviors.inputs"),
  output: $t("workspace.flows-behaviors.output"),
  reuse: $t("workspace.flows-behaviors.reuse"),
  run: $t("workspace.flows-behaviors.run"),
  delegate: $t("workspace.flows-behaviors.delegate"),
  branch: $t("workspace.flows-behaviors.branch"),
}));

const BEHAVIOR_HELP = localized<Record<BehaviorId, string>>(() => ({
  when: $t("workspace.flows-behaviors.whenHelp"),
  route: $t("workspace.flows-behaviors.routeHelp"),
  repeat: $t("workspace.flows-behaviors.repeatHelp"),
  each: $t("workspace.flows-behaviors.eachHelp"),
  check: $t("workspace.flows-behaviors.checkHelp"),
  retry: $t("workspace.flows-behaviors.retryHelp"),
  onFail: $t("workspace.flows-behaviors.onFailHelp"),
  optional: $t("workspace.flows-behaviors.optionalHelp"),
  approve: $t("workspace.flows-behaviors.approveHelp"),
  ask: $t("workspace.flows-behaviors.askHelp"),
  wait: $t("workspace.flows-behaviors.waitHelp"),
  limits: $t("workspace.flows-behaviors.limitsHelp"),
  model: $t("workspace.flows-behaviors.modelHelp"),
  inputs: $t("workspace.flows-behaviors.inputsHelp"),
  output: $t("workspace.flows-behaviors.outputHelp"),
  reuse: $t("workspace.flows-behaviors.reuseHelp"),
  run: $t("workspace.flows-behaviors.runHelp"),
  delegate: $t("workspace.flows-behaviors.delegateHelp"),
  branch: $t("workspace.flows-behaviors.branchHelp"),
}));

const BEHAVIOR_ALIASES = localized<Record<BehaviorId, string>>(() => ({
  when: $t("workspace.flows-behaviors.whenAliases"),
  route: $t("workspace.flows-behaviors.routeAliases"),
  repeat: $t("workspace.flows-behaviors.repeatAliases"),
  each: $t("workspace.flows-behaviors.eachAliases"),
  check: $t("workspace.flows-behaviors.checkAliases"),
  retry: $t("workspace.flows-behaviors.retryAliases"),
  onFail: $t("workspace.flows-behaviors.onFailAliases"),
  optional: $t("workspace.flows-behaviors.optionalAliases"),
  approve: $t("workspace.flows-behaviors.approveAliases"),
  ask: $t("workspace.flows-behaviors.askAliases"),
  wait: $t("workspace.flows-behaviors.waitAliases"),
  limits: $t("workspace.flows-behaviors.limitsAliases"),
  model: $t("workspace.flows-behaviors.modelAliases"),
  inputs: $t("workspace.flows-behaviors.inputsAliases"),
  output: $t("workspace.flows-behaviors.outputAliases"),
  reuse: $t("workspace.flows-behaviors.reuseAliases"),
  run: $t("workspace.flows-behaviors.runAliases"),
  delegate: $t("workspace.flows-behaviors.delegateAliases"),
  branch: $t("workspace.flows-behaviors.branchAliases"),
}));

const SECTION_TITLE = localized<Record<(typeof BEHAVIOR_SECTIONS)[number], string>>(() => ({
  control: $t("workspace.flows-behaviors.sectionControl"),
  quality: $t("workspace.flows-behaviors.sectionQuality"),
  people: $t("workspace.flows-behaviors.sectionPeople"),
  execution: $t("workspace.flows-behaviors.sectionExecution"),
  more: $t("workspace.flows-behaviors.sectionMore"),
}));

/** Behaviors a `[[flow:x]]` line cannot take: it runs no model of its own. */
const NOT_ON_SUBFLOW: BehaviorId[] = ["model", "run", "delegate", "limits", "output", "reuse", "route"];

export function BehaviorPicker({ configured, onPick, subflow }: { configured: BehaviorId[]; onPick: (id: BehaviorId) => void; subflow?: boolean }) {
  const [open, setOpen] = useState(false);
  const sections = (): PickerSection[] =>
    BEHAVIOR_SECTIONS.map((sec) => ({
      key: sec,
      title: SECTION_TITLE[sec],
      ...(sec === "more" ? { collapsed: { label: $t("workspace.flows-behaviors.showMore") } } : {}),
      entries: BEHAVIORS.filter((b) => b.section === sec && !(subflow && NOT_ON_SUBFLOW.includes(b.id))).map((b) => ({
        key: b.id,
        title: BEHAVIOR_LABEL[b.id],
        help: BEHAVIOR_HELP[b.id],
        aliases: BEHAVIOR_ALIASES[b.id],
        badge: configured.includes(b.id) ? $t("workspace.flows-behaviors.isSet") : undefined,
        onPick: () => {
          setOpen(false);
          onPick(b.id);
        },
      })),
    }));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={buttonVariants({ variant: "secondary", size: "sm" })}>
          <Plus aria-hidden />
          {$t("workspace.flows-behaviors.addBehavior")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-0">
        <PickerPanel placeholder={$t("workspace.flows-behaviors.findBehavior")} label={$t("workspace.flows-behaviors.addBehavior")} sections={sections} />
      </PopoverContent>
    </Popover>
  );
}
