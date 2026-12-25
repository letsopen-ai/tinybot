import type { ReactNode } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import { useAppState, useAppStore } from "@/lib/AppContext";
import {
  type Bot,
  botHasNoComputer,
  formatMachineLastSeen,
  type Machine,
  machineConnectionStatus,
} from "@/lib/api";
import { useResolvedScheme } from "@/lib/appearance";
import { type ComputerArt, botsUsingMachine, computerArt } from "@/lib/selectors";
import { getBotComputers, getPinnedMachine } from "@/lib/store";
import { deckAccent, getBotTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { ChromeIcon } from "../Art";
import { Icon } from "../Icon";
import { DeckSectionBox, useMore, useNow, useOffline } from "./parts";

const AUTO = "auto";
const NONE = "none";
const MACHINE = "machine:";
const TILES = 6;
const FACES = 3;

/** A computer drawing; bots using it look out of its screen. */
function Computer({ art, bots, off = false }: { art: ComputerArt; bots: Bot[]; off?: boolean }) {
  const scheme = useResolvedScheme();
  return (
    <span className={cn("dkPc", off && "isOff")} data-art={art} aria-hidden="true">
      <span className="dkScreen">
        {bots.slice(0, FACES).map((bot) => {
          const theme = getBotTheme(bot.theme).id;
          return (
            <span key={bot.id} style={{ background: deckAccent(theme, scheme).fill }}>
              <img src={`/assets/bots/${theme}/idle-upper-open.webp`} alt="" loading="lazy" decoding="async" />
            </span>
          );
        })}
      </span>
      <img src={`/assets/computers/${art}.webp`} alt="" loading="lazy" decoding="async" />
    </span>
  );
}

function names(bots: Bot[]): string {
  if (bots.length === 1) return `${bots[0]!.name} is using it`;
  if (bots.length === 2) return `${bots[0]!.name} and ${bots[1]!.name} are using it`;
  return `${bots.length} bots are using it`;
}

export function DeckComputers({ bot }: { bot: Bot }) {
  const state = useAppState();
  const store = useAppStore();
  const offline = useOffline();
  const now = useNow(60_000);
  const computers = getBotComputers(state, bot.id);
  const pin = getPinnedMachine(state, bot);
  const choice = botHasNoComputer(bot) ? NONE : pin ? MACHINE + pin.id : AUTO;
  // The chosen computer leads the list, so a long one never hides it.
  const sorted = [...computers].sort((a, b) => Number(b.id === pin?.id) - Number(a.id === pin?.id));
  const { shown, button } = useMore(sorted, TILES);

  function choose(value: string): void {
    if (value === choice) return;
    if (value === AUTO) store.chooseComputer(bot.id, { kind: "auto" });
    else if (value === NONE) store.chooseComputer(bot.id, { kind: "none" });
    else store.chooseComputer(bot.id, { kind: "machine", machineId: value.slice(MACHINE.length) });
  }

  function tile(value: string, name: string, art: ReactNode, status: ReactNode) {
    return (
      <Radio key={value} value={value} className="dkTile">
        {art}
        <b>{name}</b>
        {status}
        <span className="dkPick" aria-hidden="true">
          <Icon name="check" size={15} />
        </span>
      </Radio>
    );
  }

  function machineTile(machine: Machine) {
    const status = machineConnectionStatus(machine);
    const using = botsUsingMachine(state, machine.id, bot.id);
    return tile(
      MACHINE + machine.id,
      machine.name,
      <Computer art={computerArt(machine)} bots={using} off={status === "disconnected"} />,
      <span className={cn("dkStat", status === "connected" && "isOn")}>
        <i className={cn("workingDot", using.length === 0 && "isStill")} aria-hidden="true" />
        {using.length > 0
          ? names(using)
          : status === "connected"
            ? "Connected"
            : status === "disconnected"
              ? (formatMachineLastSeen(machine, now) ?? "Not connected")
              : "Checking…"}
      </span>,
    );
  }

  const connected = computers.filter((machine) => machineConnectionStatus(machine) === "connected");
  const unavailable = state.machinesAvailable === false;

  return (
    <DeckSectionBox
      icon="computers"
      title="Computers"
      className="dkComputers"
      action={
        computers.length > 0 ? (
          <button type="button" className="dkText" onClick={() => store.openBotComputers(bot.id)}>
            Manage
          </button>
        ) : null
      }
    >
      {computers.length === 0 ? (
        <>
          <p className="dkEmpty">
            {unavailable
              ? "Computers aren’t available on this server yet."
              : state.machines.length > 0
                ? `${bot.name} isn’t allowed on any computer yet.`
                : `No computers yet. Add one and ${bot.name} can work on it.`}
          </p>
          {unavailable ? null : (
            <button
              type="button"
              className="pill"
              onClick={() =>
                state.machines.length > 0
                  ? store.openAppSettings("computers")
                  : store.openRoot({ name: "pair" })
              }
            >
              {state.machines.length > 0 ? "Open computers" : "Add computer"}
            </button>
          )}
        </>
      ) : (
        <>
          <RadioGroup
            className="dkTiles"
            aria-label={`Computer for ${bot.name}`}
            value={choice}
            isDisabled={offline}
            onChange={choose}
          >
            {tile(
              AUTO,
              `Let ${bot.name} choose`,
              <span className="dkPair" aria-hidden="true">
                <Computer art="desktop" bots={[]} />
                <Computer art="laptop" bots={[bot]} />
              </span>,
              <span className="dkStat">
                {connected.length > 0 ? "Any connected" : "None connected now"}
              </span>,
            )}
            {shown.map(machineTile)}
            {tile(
              NONE,
              "No computer",
              <span className="dkPc" aria-hidden="true">
                <ChromeIcon name="chat" size={72} />
              </span>,
              <span className="dkStat">Chat only</span>,
            )}
          </RadioGroup>
          {button}
        </>
      )}
    </DeckSectionBox>
  );
}
