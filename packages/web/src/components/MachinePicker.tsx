import { useEffect, useId, useRef, useState } from "react";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { botHasNoComputer } from "@/lib/api";
import { getActiveBot, getBotComputers, getPinnedMachine } from "@/lib/store";
import type { ActiveRunComputer } from "@/lib/selectors";
import { cn } from "@/lib/utils";
import { ChromeIcon } from "./Art";
import { MachineStatus } from "./BotBits";
import { Icon } from "./Icon";

/**
 * Compact header picker for the active bot's computer preference.
 *
 * Unpinned means the bot chooses per task, so the pill names the bot's pick;
 * a pin shows the pinned computer. Pinning is a preference, not an exclusive
 * default: the bot may still use another allowed computer for a task.
 */
export function MachinePicker({
  activeComputer = null,
}: {
  activeComputer?: ActiveRunComputer | null;
} = {}) {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const pin = getPinnedMachine(state, bot);
  const noComputer = botHasNoComputer(bot);
  const allowed = getBotComputers(state, bot.id);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // A bot switch closes the menu so the list never describes the old bot.
  useEffect(() => {
    setOpen(false);
  }, [bot.id]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent): void {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function chooseLetBotPick(): void {
    store.chooseComputer(bot.id, { kind: "auto" });
    setOpen(false);
  }

  function chooseNoComputer(): void {
    store.chooseComputer(bot.id, { kind: "none" });
    setOpen(false);
  }

  function chooseMachine(machineId: string): void {
    if (noComputer || pin?.id !== machineId) {
      store.chooseComputer(bot.id, { kind: "machine", machineId });
    }
    setOpen(false);
  }

  function openManageComputers(): void {
    setOpen(false);
    store.openAppSettings("computers");
  }

  const label = noComputer ? "No computer" : pin ? pin.name : `${bot.name}’s pick`;

  return (
    <div className="machinePicker" ref={rootRef}>
      <button
        type="button"
        className={cn(
          "pill machinePickerTrigger",
          pin && !noComputer && "pinned",
          noComputer && "noComputer",
          activeComputer && "isActive",
        )}
        aria-label={`Computer, ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {activeComputer ? (
          <span
            className="activeComputerDot"
            role="status"
            aria-live="polite"
            aria-label={`Using ${activeComputer.name}`}
            title={`Using ${activeComputer.name}`}
          />
        ) : null}
        {noComputer ? (
          <Icon name="laptop" size={19} />
        ) : pin ? (
          <Icon name="pin" size={17} />
        ) : (
          <ChromeIcon name="computers" size={24} />
        )}
        <span>{label}</span>
        <Icon name="down" size={15} />
      </button>
      {open ? (
        <div className="machinePickerMenu" id={menuId} role="menu" aria-label="Computer">
          <div className="machinePickerLabel">Computer</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!noComputer && !pin}
            className={cn("machinePickerOption", !noComputer && !pin && "selected")}
            onClick={chooseLetBotPick}
          >
            <span className="grow">Let {bot.name} choose</span>
            {!noComputer && !pin ? <Icon name="check" size={17} /> : null}
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={noComputer}
            className={cn("machinePickerOption", noComputer && "selected")}
            onClick={chooseNoComputer}
          >
            <Icon name="laptop" size={19} />
            <span className="grow">No computer</span>
            {noComputer ? <Icon name="check" size={17} /> : null}
          </button>
          {allowed.map((machine) => {
            const selected = pin?.id === machine.id;
            return (
              <button
                key={machine.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={cn("machinePickerOption", selected && "selected")}
                onClick={() => chooseMachine(machine.id)}
              >
                <ChromeIcon name="computers" size={22} />
                <span className="grow">{machine.name}</span>
                <MachineStatus machine={machine} className="machinePickerStatus" />
                {selected ? <Icon name="check" size={17} /> : null}
              </button>
            );
          })}
          <div className="machinePickerSep" />
          <button
            type="button"
            role="menuitem"
            className="machinePickerManage"
            onClick={openManageComputers}
          >
            Manage computers
          </button>
        </div>
      ) : null}
    </div>
  );
}
