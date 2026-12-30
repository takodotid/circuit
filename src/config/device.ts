import type { IP, Secret } from "./common";
import type { Firewall } from "./firewall";
import type { Interfaces, Port } from "./interfaces";
import type { Management } from "./management";
import type { Monitoring } from "./monitoring";
import type { AnyFacts, NetworkFacts } from "./network";
import type { Qos } from "./qos";
import type { Routing } from "./routing";
import type { Services } from "./services";
import type { Switching } from "./switching";
import type { System } from "./system";

/** A computer with a connection to the console ports of the devices, such as a laptop near the rack. Circuit logs in to it through SSH. The computer must have Python 3. */
export type Jump = {
    /** The address or the hostname of the computer. */
    host: string;
    /** The user name that Circuit uses to log in. This user must have permission to open the serial ports. */
    user: string;
    /** The password of the user. */
    password: Secret;
    /** The SSH port. The default is 22. */
    port?: number;
    /** If the jump host is behind a Cloudflare Tunnel, write this field. Circuit then connects with `cloudflared access ssh`. Thus you must install `cloudflared` on your computer. */
    cloudflared?: true;
};

/** A serial console. Its cable connects to a jump host, or to the computer that runs Circuit. */
export type Console = {
    /** The jump host that the console cable connects to. If you do not write it, the cable connects to the computer that runs Circuit. */
    jump?: Jump;
    /** The serial port. On Linux or macOS, it is a path in `/dev`. A path in `/dev/serial/by-path/` stays the same if two adapters swap their names. On Windows, it is a COM port, such as `COM3`. */
    port: string;
    /** The speed of the serial line in bit/s, for example 9600 or 115200. */
    baud: number;
    /** If the console tells you to enter a password but not a user name, write this field. Circuit then does not enter a user name. It continues to use the password of `connection.user`. */
    password_only?: true;
};

/** The data that Circuit uses to log in: a `host`, a `console`, or the two fields. `U` is the user names of the device. */
export type Connection<U extends string> = {
    /** The management address that Circuit connects to. Circuit does not get this address from an interface, thus you must write it here. If only the console gives access to the device, do not write this field. */
    host?: IP;
    /** The user name that Circuit uses to log in, from `system.users`. Circuit logs in with the password of this user, or with one of the `ssh_keys`. */
    user: U;
    /** The SSH port. The default is 22. */
    port?: number;
    /** The serial console of the device, for `--console`. Use it before the device has a management address, or when the management network is down. */
    console?: Console;
};

/** The names that a device declares, by type. A field that refers to a name accepts only one of these names. */
export type Names = {
    /** The keys of `interfaces.ethernet`. */
    port: string;
    /** The keys of `interfaces.lag`. */
    lag: string;
    /** The keys of `interfaces.vlan_interface`. */
    vlanInterface: string;
    /** The keys of `interfaces.bridge`, `.loopback`, `.gre`, `.vxlan`, `.ipsec`, `.wireguard`, `.eoip`, `.pseudowire`, and `.pppoe_client`. */
    interface: string;
    /** The keys of `switching.vlans`. */
    vlan: string;
    /** The keys of `switching.acls`. */
    acl: string;
    /** The keys of `routing.policies`. */
    policy: string;
    /** The keys of `routing.prefix_sets`. */
    prefixSet: string;
    /** The keys of `routing.bgp.neighbor_groups`. */
    neighborGroup: string;
    /** The keys of `routing.tables`. */
    table: string;
    /** The keys of `routing.vrfs`. */
    vrf: string;
    /** The keys of `firewall.address_sets`. */
    addressSet: string;
    /** The keys of `firewall.interface_sets`. */
    interfaceSet: string;
    /** The keys of `system.users`. */
    user: string;
    /** The keys of `system.certificates`. */
    certificate: string;
    /** The keys of `qos.classes`. */
    qosClass: string;
    /** The keys of `qos.schedulers`. */
    scheduler: string;
    /** The keys of `routing.mpls.rsvp_te.admin_groups`. */
    adminGroup: string;
    /** All ports and interfaces: `port`, `lag`, `vlanInterface`, and `interface` together. */
    anyInterface: string;
};

/**
 * The groups of a device. A part can add to each group.
 *
 * - `N` is the names that the device declares.
 * - `Ethernet` is the ports of the device.
 * - `Part` is true in a part. There, BGP contains only the data that the part adds.
 * - `Net` is the data from the network: the `untrusted_vlans` check, if it is on, and the `communities`.
 */
export type Groups<N extends Names, Ethernet, Part extends boolean = false, Net extends NetworkFacts = AnyFacts> = {
    /** The device: its banner, time, DNS resolvers, users, certificates, local logs, software, and hardware. */
    system?: System<N["user"], N["certificate"], NoInfer<N["anyInterface"]>, NoInfer<N["vrf"]>>;
    /** The access for persons and tools, for example SSH, HTTPS, the API, the native protocol, and the console. */
    management?: Management<NoInfer<N["anyInterface"]>, NoInfer<N["certificate"]>, NoInfer<N["addressSet"]>, NoInfer<N["vrf"]>>;
    /** The data that the device sends to collectors: SNMP, syslog, flow export, and optics. This group also contains the ICMP probes of the device. */
    monitoring?: Monitoring<NoInfer<N["anyInterface"]>, NoInfer<N["certificate"]>, NoInfer<N["vrf"]>>;
    /** All ports and interfaces, by type: `ethernet`, `lag`, `vlan_interface`, `bridge`, `loopback`, `gre`, `vxlan`, `ipsec`, `wireguard`, `eoip`, `pseudowire`, and `pppoe_client`. */
    interfaces?: Interfaces<
        Ethernet,
        N["lag"],
        N["vlanInterface"],
        N["interface"],
        NoInfer<N["vlan"]>,
        NoInfer<N["vrf"]>,
        NoInfer<N["table"]>,
        NoInfer<N["certificate"]>,
        NoInfer<N["anyInterface"]>,
        NoInfer<N["scheduler"]>
    >;
    /** The layer 2 settings that apply to all ports: VLANs, reserved VLANs, STP, DHCP snooping, ARP inspection, RA guard, LLDP, and ACLs. */
    switching?: Switching<N["vlan"], N["acl"], NoInfer<N["anyInterface"]>, Net["untrusted"]>;
    /** The services that the device gives to hosts: DHCP, DHCPv6, DHCP relay, PPPoE, IPsec remote access, DNS, DNS64, NTP, and UPnP. */
    services?: Services<NoInfer<N["anyInterface"]>, NoInfer<N["vrf"]>, NoInfer<N["interfaceSet"]>, NoInfer<N["certificate"]>>;
    /**
     * The routes of the device:
     *
     * - Routing tables, VRFs, imports between VRFs, policy routing, and static routes.
     * - BGP, OSPF, IS-IS, MPLS, BFD, and RPKI.
     * - Route policies and prefix sets.
     */
    routing?: Routing<
        N["policy"],
        N["prefixSet"],
        N["neighborGroup"],
        N["table"],
        N["vrf"],
        NoInfer<N["anyInterface"]>,
        N["adminGroup"],
        Part,
        Net
    >;
    /**
     * The packets that the device accepts, and the changes that it makes to them:
     *
     * - Address sets, interface sets, filters, and NAT.
     * - Flood limits, TCP MSS clamps, and packets with protocol errors.
     * - Untracked prefixes and connection-tracking helpers.
     * - Policy-based IPsec.
     */
    firewall?: Firewall<N["addressSet"], NoInfer<N["anyInterface"]>, N["interfaceSet"], NoInfer<N["certificate"]>>;
    /** The classes of traffic, and the procedure that sends each class: marking, classes, and schedulers. */
    qos?: Qos<NoInfer<N["anyInterface"]>, NoInfer<N["addressSet"]>, NoInfer<N["interfaceSet"]>, N["qosClass"], N["scheduler"]>;
};

/**
 * The full configuration of one device. If a setting is not here, Circuit removes it from the device, or sets it to its default.
 *
 * - `N` is the names that the device declares. A reference to a different name is an error.
 * - `Ethernet` is the ports of the device. They must agree with the model.
 * - `Site` is the sites of the network.
 * - `Net` is the data from the network: the `untrusted_vlans` check, if it is on, and the `communities`.
 */
export type Device<
    Platform extends string,
    Model extends string,
    Site extends string,
    N extends Names,
    Ethernet,
    Name extends string = string,
    Net extends NetworkFacts = AnyFacts,
> = {
    /** The hostname of the device. It is also the name of the device in the network. A source uses this name as the key when it gives a part to the device. */
    name: Name;
    /** The site of the device, from the `sites` of the network. It is also the site in NetBox and the group in LibreNMS. */
    site: Site;
    /** The role of the device in NetBox, for example `Core switch`. If NetBox does not have a role with that name, Circuit creates it. If the network has `integrations.netbox`, each device must have a role. */
    role?: string;
    /** The operating system of the device. It sets the syntax of the config and the protocol that Circuit uses to connect. */
    platform: Platform;
    /** The hardware model, from the list of the platform. It sets the names of the ports. */
    model: Model;
    /** The data that Circuit uses to log in. */
    connection: Connection<NoInfer<N["user"]>>;
} & Groups<N, Ethernet, false, Net>;

/** A part of a device. A source gives the part to the hostname of the device. The part contains the data that an upstream, a tenant, or a monitoring host adds. The device, or one of its parts, must declare each name that the part uses. */
export type Part<N extends Names, Ethernet, Net extends NetworkFacts = AnyFacts> = {
    /** The data that Circuit uses to log in. In a part, write only the data that the part adds, such as the console. */
    connection?: Partial<Connection<NoInfer<N["user"]>>>;
} & Groups<N, Ethernet, true, Net>;

/** All names, for a part or for a device in the network. */
type AnyNames = { [K in keyof Names]: string };

/** A port as a part writes it, before Circuit checks its names for the device. */
export type AnyPort = Port<string, string, string, string, string, string>;

/** A device in the list of the network. */
export type AnyDevice = Device<string, string, string, AnyNames, Record<string, AnyPort>>;

/**
 * A part of one or more devices, in a different file. A source gives the part to each device, by the hostname of the device. Some examples are:
 *
 * - The VLAN, the sessions, and the policies of an upstream on the router.
 * - The ports of a tenant on a switch.
 * - The data that all devices send to the monitoring hosts.
 *
 * A part has the fields of a device, but not `site`, `platform`, and `model`. Some mandatory fields of a device are optional in a part. Thus a part can add BGP neighbors without the AS, or a console without the user.
 *
 * A part can use a name, such as a VLAN, an interface, or a policy. When the part goes into a device, Circuit checks these names. The device, or one of its parts, must declare them.
 */
export type DevicePart = Part<AnyNames, Record<string, AnyPort>>;
