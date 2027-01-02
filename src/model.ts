import type * as C from "./config/index";

export type {
    AdvertisedPrefix,
    AsNumbers,
    AsRange,
    BgpFamily,
    BoundHost,
    Certificate,
    CpuProtection,
    Dscp,
    Ethertype,
    Exchange,
    Family,
    FloodAction,
    FloodLimits,
    Helper,
    IP,
    IPv4,
    IPv6,
    DeviceLink,
    DhGroup,
    IpsecEncryption,
    IpsecEsp,
    IpsecIdentity,
    IpsecIke,
    IpsecIntegrity,
    Limit,
    QosTrust,
    TwoRateLimit,
    Link,
    MacAddress,
    PortRange,
    Ports,
    Prefix,
    PrefixDelegation,
    Protocol,
    Rate,
    RemoteAccessSelector,
    TrafficSelector,
} from "./config/index";
export type {
    Secret,
    Severity,
    SnmpTrapTarget,
    SnmpUser,
    Stp,
    Threshold,
    Vrrp,
    WireGuardPeer,
    Bfd,
    RpkiServer,
    IsisAuthentication,
    OspfAuthentication,
    OspfInterface,
    PrefixSet,
    RadiusServer,
    PerPrefix,
    RateLimit,
    RouterAdvertisement,
    RouteSet,
    User,
    Vlan,
} from "./config/index";

export type Device = C.AnyDevice;

export type Port = C.AnyPort;

export type Lag = C.Lag<string, string>;
export type VlanInterface = C.VlanInterface<string, string>;
export type Loopback = C.Loopback<string>;
export type Gre = C.Gre<string>;
export type Vxlan = C.Vxlan<string>;
export type EvpnVxlan = C.EvpnVxlan<string> & Partial<Record<Exclude<keyof C.Switched<string>, "access_vlan">, never>>;
export type Ipsec = C.Ipsec & Partial<Record<Exclude<keyof C.Base<string>, keyof C.Ipsec>, never>>;
export type IpsecTunnel = C.IpsecTunnel & Partial<Pick<C.Ipsec, "liveness_check" | "nat_traversal" | "nat_keepalive">>;
export type PolicyIpsec = C.PolicyIpsec & Partial<Record<"nat_traversal" | "nat_keepalive", never>>;
export type WireGuard = C.WireGuard<string, string>;
export type Eoip = C.Eoip<string, string>;
export type Bridge = C.Bridge<string, string>;
export type Pseudowire = C.Pseudowire<string> &
    Partial<Record<Exclude<keyof C.Base<string> | keyof C.Switched<string>, keyof C.Pseudowire<string>>, never>>;

export type PppoeClient = C.PppoeClient<string, string, string> &
    Partial<Record<Exclude<keyof C.Base<string>, keyof C.PppoeClient<string, string, string>>, never>>;

export type Interface =
    Lag | VlanInterface | Loopback | Gre | Vxlan | EvpnVxlan | Ipsec | WireGuard | Bridge | Eoip | Pseudowire | PppoeClient;

export type InterfaceKind =
    "lag" | "vlan_interface" | "loopback" | "gre" | "vxlan" | "ipsec" | "wireguard" | "bridge" | "eoip" | "pseudowire" | "pppoe_client";

export type Switched = C.Switched<string>;
export type Routed = C.Routed<string>;
export type Address = C.Address;

export type FilterMatch = C.FilterMatch<string, string, string>;
export type FilterRule = C.FilterRule<string, string, string>;
export type NatRule = C.NatRule<string, string, string>;
export type PoolNatRule = Extract<NatRule, { to_pool: unknown }>;
export type DeterministicPoolNatRule = Extract<PoolNatRule, { port_allocation: "deterministic" }>;
export type DynamicPoolNatRule = Extract<PoolNatRule, { port_allocation: "dynamic" }>;
export type TcpMssRule = C.TcpMssRule<string, string, string>;
export type FloodLimitRule = C.FloodLimitRule<string, string, string>;
export type FloodMatch = C.FloodMatch<string, string, string>;
export type MarkingRule = C.MarkingRule<string, string, string>;
export type Scheduler = C.Scheduler<string>;
export type Queue = C.Queue<string>;
export type Red = C.Red;
export type AclRule = C.AclRule<string>;
export type PolicyRule = C.PolicyRule<string, string>;
export type RouteRule = C.RouteRule<string>;
export type RouteMatch = C.RouteMatch<string>;
export type CallRule = C.CallRule<string>;
export type RoutingRule = C.RoutingRule<string, string>;
export type StaticRoute = C.StaticRoute<string, string, string>;
export type NeighborSettings = C.NeighborSettings<string, string>;
export type Neighbor = C.Neighbor<string, string, string>;
export type Service = C.Service;
export type Console = C.Console;
export type Jump = C.Jump;
export type DhcpServer = C.DhcpServer<string, string>;
export type Dhcpv6Server = C.Dhcpv6Server<string, string>;
export type DhcpRelay = C.DhcpRelay<string>;
export type PppoeServer = C.PppoeServer<string, string>;
export type IpsecRemoteAccess = C.IpsecRemoteAccess;
export type FlowExport = C.FlowExport<string>;
export type SyslogServer = C.SyslogServer;
export type Probe = C.Probe;
export type Ospf = C.Ospf<string>;
export type OspfArea = C.OspfArea<string>;
export type Isis = C.Isis<string>;
export type Mpls = C.Mpls<string>;
export type RsvpTe = C.RsvpTe<string>;
export type RsvpTeTunnel = C.RsvpTeTunnel;
export type TunnelPath = C.TunnelPath;

export type Finding = {
    level: "error" | "warning";
    device?: string;
    message: string;
};
