import { panels as eos } from "./eos/panels";
import { panels as fortios } from "./fortios/panels";
import { panels as junos } from "./junos/panels";
import type { PanelSpec } from "./panel";
import { panels as raisecom } from "./raisecom-ros/panels";
import { panels as routeros } from "./routeros/panels";
import { panels as vrp } from "./vrp/panels";

export const PANELS: Record<string, Record<string, PanelSpec>> = { routeros, vrp, "raisecom-ros": raisecom, junos, fortios, eos };
