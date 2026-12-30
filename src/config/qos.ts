import type { Dscp, Named, OneOrMore, Ordered, Rate } from "./common";
import type { FilterMatch } from "./firewall";

/** An IEEE 802.1Q priority, 0 to 7. This is the PCP in a VLAN tag. Best-effort traffic has 0. The value 1 is for Background traffic, which is below 0. The values 2 to 7 are above 0: 5 is for voice, and 6 and 7 are for network control. */
export type Pcp = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** The conditions on a packet. The packet must match all of them. They are the conditions of a firewall rule and the ingress DSCP. The state of the connection and the TCP flags are not available, because all packets of a flow get the same mark. For a list in `dscp`, Circuit writes one rule for each value, after `src` and `dst`. */
export type MarkingMatch<I extends string, AS extends string, IS extends string> = Omit<
    FilterMatch<I, AS, IS>,
    "connection_state" | "connection_nat_state" | "tcp_flags"
> & {
    /** The DSCP of the packet when it comes to the device. In a list, one match is enough. */
    dscp?: OneOrMore<Dscp>;
};

/** The marks that a rule writes in a packet, and the class that sets the queue of the packet. Write a DSCP, a PCP, or a class, or more than one of them. */
export type Marking<C extends string = string> =
    | {
          /** The new DSCP of the packet. */
          dscp: Dscp;
          /** The new PCP of the packet, in the VLAN tag of the egress interface. A packet without a tag does not have a PCP. */
          pcp?: Pcp;
          /** The class of the packet, from `qos.classes`. It sets the queue of the packet on this device, and the new DSCP has no effect on that. The next device uses the DSCP to find the class. */
          class?: C;
      }
    | {
          /** The new DSCP of the packet. */
          dscp?: Dscp;
          /** The new PCP of the packet, in the VLAN tag of the egress interface. A packet without a tag does not have a PCP. */
          pcp: Pcp;
          /** The class of the packet, from `qos.classes`. It sets the queue of the packet on this device, and the new DSCP has no effect on that. The next device uses the DSCP to find the class. */
          class?: C;
      }
    | {
          /** The new DSCP of the packet. */
          dscp?: Dscp;
          /** The new PCP of the packet, in the VLAN tag of the egress interface. A packet without a tag does not have a PCP. */
          pcp?: Pcp;
          /** The class of the packet, from `qos.classes`. It sets the queue of the packet on this device, and the new DSCP has no effect on that. The next device uses the DSCP to find the class. */
          class: C;
      };

/** One marking rule. The condition comes first: `{ if: { protocol: "udp", dst_port: 5060 }, then: { dscp: "cs5" } }`. If you do not write `if`, the rule marks all packets that the device routes. */
export type MarkingRule<I extends string, AS extends string, IS extends string, C extends string = string> = {
    /** The text that the device shows with the rule. */
    description?: string;
    /** The packets that the rule marks. The default is all packets that the device routes. */
    if?: MarkingMatch<I, AS, IS>;
    /** The marks and the class for a packet that matches. */
    then: Marking<C>;
};

/** A class of traffic, by its DSCPs, its PCPs, or the two types of mark. If a port trusts one of these marks, an ingress packet with that mark is in the class. If a marking rule writes one of the DSCPs in a packet, that packet is also in the class. */
export type QosClass =
    | {
          /** The DSCPs of the class, for example `["af41", "af42", "af43"]` for video calls (RFC 4594). A DSCP can be in only one class. */
          dscp: readonly Dscp[];
          /**
           * The PCPs of the class, from the VLAN tag of the ingress packet (IEEE 802.1Q). For example, `[5]` is for calls from phones that do not set a DSCP. A PCP can be in only one class.
           *
           * An ingress packet without a tag has PCP 0, which is the default priority of its port. The `pcp` of a marking rule changes the egress PCP of a packet, but not its class.
           */
          pcp?: readonly Pcp[];
      }
    | {
          /** The DSCPs of the class, for example `["af41", "af42", "af43"]` for video calls (RFC 4594). A DSCP can be in only one class. */
          dscp?: readonly Dscp[];
          /**
           * The PCPs of the class, from the VLAN tag of the ingress packet (IEEE 802.1Q). For example, `[5]` is for calls from phones that do not set a DSCP. A PCP can be in only one class.
           *
           * An ingress packet without a tag has PCP 0, which is the default priority of its port. The `pcp` of a marking rule changes the egress PCP of a packet, but not its class.
           */
          pcp: readonly Pcp[];
      };

/**
 * RED, which is Random Early Detection (RFC 2309, RFC 7567). Before the queue is full, RED discards packets at random. The average level of the queue sets the number of these packets.
 *
 * When a sender finds that a packet is missing, it decreases its rate. With RED, the sender does this before the queue is full. Thus the queue stays short. All packets of the queue have the same thresholds, for each drop precedence (RFC 2597).
 */
export type Red = {
    /** The average level below which RED discards no packets. It is an integer: a percentage of the `depth_packets` of the queue. It must be less than `max_threshold_percent`. */
    min_threshold_percent: number;
    /** The average level above which the queue discards all new packets. It is an integer up to 100: a percentage of the `depth_packets` of the queue. Between the two thresholds, the queue discards packets at random. When the level increases, it discards more packets. */
    max_threshold_percent: number;
};

/** The number of packets that a queue holds, and the method that it uses to discard packets. */
export type QueueManagement = {
    /** The maximum number of packets in the queue. It is an integer, 1 or more. When the queue is full, it discards each new packet (tail drop). The default is the default depth of the platform, for example 10 packets on RouterOS. */
    depth_packets?: number;
    /** RED, which discards packets at random before the queue is full. This field needs `depth_packets`. If you do not write it, the queue discards packets only when it is full. */
    red?: Red;
};

/**
 * A queue that the interface sends before all weighted queues. Use it for calls (RFC 3246), or for the traffic of the routers (RFC 4594). If there is more than one strict queue, the interface sends a packet from each of them in turn.
 *
 * RouterOS sends a strict queue first only up to its `max`. It reserves this rate for the queue also when the weighted queues are full. Thus on RouterOS, each strict queue must have `max`.
 */
export type StrictQueue<C extends string> = QueueManagement & {
    /** The class in the queue, from `qos.classes`. */
    class: C;
    /** With `strict`, the interface sends the queue before the weighted queues. */
    priority: "strict";
    /** The maximum rate of the queue. Thus the queue cannot use the full rate of the weighted queues (RFC 3246, section 2.10). The device discards the traffic above this rate. It must not be more than the `rate` of the scheduler. If there are weighted queues, the sum of all strict `max` values must be less than that `rate`. */
    max?: Rate;
    share?: never;
};

/**
 * A queue that gets a share of the rate that the strict queues do not use.
 *
 * On RouterOS, the share applies to the rate of the scheduler minus the `max` of all strict queues. If a queue does not use its rate, RouterOS divides that rate equally between the weighted queues. It does not use the shares for this.
 */
export type WeightedQueue<C extends string> = QueueManagement & {
    /** The class in the queue, from `qos.classes`. */
    class: C;
    /** The part of the remaining rate for this queue, after the strict queues. It is an integer in percent, 1 to 100. The sum of the shares in a scheduler must be 100. */
    share: number;
    priority?: never;
    max?: never;
};

/** A queue of a scheduler. It contains the packets of one class, and is a strict queue or a weighted queue. */
export type Queue<C extends string> = StrictQueue<C> | WeightedQueue<C>;

/** The procedure that an interface uses to send its egress traffic. It has one queue for each class, and sets the sequence of the queues. To use it, write its name in the `scheduler` field of an interface. */
export type Scheduler<C extends string> = {
    /** The maximum rate for all egress traffic of the interface. It is below the speed of the interface, and is the parent of the queues (hierarchical shaping). Packets wait in their queues only when there is more traffic than this rate. This field is mandatory on RouterOS. */
    rate?: Rate;
    /** One queue for each class of `qos.classes`. Circuit checks that no class is missing. The sequence of the list has no effect. */
    queues: readonly Queue<C>[];
};

/**
 * The classes of traffic on the device.
 *
 * - `I` is the ports and interfaces of the device.
 * - `AS` is the address sets of the device.
 * - `IS` is the interface sets of the device.
 * - `C` is the classes.
 * - `S` is the schedulers.
 */
export type Qos<I extends string, AS extends string, IS extends string, C extends string = string, S extends string = string> = {
    /**
     * Rules that mark the packets that the device routes. Thus the next devices can identify the class of each packet (RFC 2475).
     *
     * The rules are in sequence. The first rule that matches a packet marks it, and the device skips the remaining rules. If no rule matches a packet, the packet keeps its DSCP.
     *
     * A rule also gives a class to the packet. The mark that the port trusts has no effect on this. The class is the `class` of the rule. If the rule has no `class`, it is the class that contains the new DSCP.
     *
     * The device does not mark packets that it sends or receives, or packets that it switches in a VLAN.
     *
     * FortiOS marks sessions, not packets. The rule that matches the first packet of a session marks all packets of the session in the same direction. The replies keep their DSCP.
     */
    marking?: Ordered<MarkingRule<I, AS, IS, NoInfer<C>>>;
    /**
     * Classes of traffic by name. Each class has DSCPs (the behavior aggregates of RFC 2475) or PCPs, for example `voice: { dscp: ["ef"], pcp: [5] }`. The first of these conditions that is true sets the class of a packet:
     *
     * 1. A marking rule gives a class to the packet.
     * 2. The port trusts the DSCP, and a class contains the egress DSCP of the packet.
     * 3. The port trusts the PCP, and a class contains the ingress PCP of the packet.
     * 4. If no other condition is true, the class is `default_class`. The marks in that class are only for information.
     *
     * A port trusts the marks in its `qos_trust`. Without `qos_trust`, it trusts no marks. To sort packets by address or port, give them a class in `marking`.
     *
     * FortiOS sorts sessions, not packets. The first packet of a session sets the class of all its packets, in the two directions. The traffic that the firewall sends gets `default_class`.
     */
    classes?: Named<C, QosClass>;
    /** The class of the packets that are not in a different class, from `qos.classes`. If you write `classes`, this field is mandatory. */
    default_class?: NoInfer<C>;
    /** Schedulers by name. Each one is a procedure to send egress traffic. To use one, write its name in the `scheduler` field of a port, a LAG, or a VLAN interface. */
    schedulers?: Named<S, Scheduler<NoInfer<C>>>;
};
