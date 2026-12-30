import type { Vrrp } from "../../model";
import type { Step } from "../platform";

export class VrpVrrp {
    private static readonly ADDRESS = /^(undo )?vrrp vrid (\d+) virtual-ip /;

    static lines(group: Vrrp): string[] {
        const lines = [`vrrp vrid ${group.id} virtual-ip ${group.address}`];
        if (group.priority !== undefined) lines.push(`vrrp vrid ${group.id} priority ${group.priority}`);
        if (!group.preempt) lines.push(`vrrp vrid ${group.id} preempt disable`);
        if (group.interval !== undefined && group.interval !== 1) lines.push(`vrrp vrid ${group.id} timer advertise ${group.interval}`);
        return lines;
    }

    static order(steps: Step[]): Step[] {
        for (const step of steps) {
            const send = step.send;
            for (let index = 0; index < send.length; index++) {
                const undone = VrpVrrp.ADDRESS.exec(send[index]!);
                if (!undone?.[1]) continue;

                const fresh = send.findIndex(
                    (line, at) => at > index && VrpVrrp.ADDRESS.exec(line)?.[2] === undone[2] && !line.startsWith("undo ")
                );
                if (fresh !== -1) send.splice(index, 0, ...send.splice(fresh, 1));
            }
        }
        return steps;
    }
}
