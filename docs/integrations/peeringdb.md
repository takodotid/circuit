---
description: Keep your network's presence at each internet exchange on PeeringDB in sync with your project.
---

# PeeringDB

`circuit sync peeringdb` keeps your presence at each exchange on [PeeringDB](https://www.peeringdb.com) in sync with your project. [How sync works](/integrations/) explains the plan, CI, and several networks.

## What it syncs

Circuit syncs each port or interface whose `exchange` has a `peeringdb_ixlan`:

| On PeeringDB          | From your project                                                               |
| --------------------- | ------------------------------------------------------------------------------- |
| Speed                 | `exchange.speed`, in Mbit/s                                                     |
| IPv4 and IPv6 address | The interface's first global address of each kind                               |
| Route server peer     | Yes if a BGP neighbor on the interface's subnet, or its group, has `role: "rs"` |

## What it changes and deletes

- **Adds** each presence PeeringDB doesn't have.
- **Changes** each one that differs, but never its `operational` flag.
- **Deletes nothing.** The plan lists a presence your project doesn't have under **Left alone**, so you can remove it by hand.

Circuit publishes only global addresses. The plan lists a private or shared address under Left alone, and Circuit doesn't send a presence without a global address.

## Before you start

1. **Check that your network has a record on PeeringDB.** Circuit adds presences to it, but doesn't make the record.
2. **Make an API key** on PeeringDB, under your profile, with write access to your network.
3. **Find the ID of each exchange LAN** on the exchange's page on PeeringDB. It is the `ixlan_id`.

## Set it up

PeeringDB needs your network's `asn`:

```ts
// circuit.ts
asn: 64500,
integrations: {
    peeringdb: { api_key: secret("PEERINGDB_API_KEY") },
},
```

On the interface that faces the exchange:

```ts
// In interfaces
vlan_interface: {
    "de-cix": {
        vlan: "de-cix",
        addresses: ["192.0.2.10/24", "2001:db8:ffff::10/64"],
        exchange: { name: "DE-CIX Frankfurt", speed: 25000, peeringdb_ixlan: 31 },
    },
},
```

Write your real addresses. The ones on this page are for documentation, and Circuit doesn't publish them.

Then set the key:

```sh
circuit secrets set PEERINGDB_API_KEY
```

## Sync PeeringDB

`circuit sync peeringdb` shows a plan such as this one, then asks:

```
PeeringDB (AS64500): 2 change(s)
  + DE-CIX Frankfurt: 25000 Mbit/s, route server yes, 192.0.2.10, 2001:db8:ffff::10
  ~ AMS-IX (edge-01 ams-ix)
      speed: 10000 to 100000 Mbit/s

Left alone:
  LINX LON1 (203.0.113.99) is on PeeringDB but not in the project. Remove it there by hand if you left.
  edge-02 nl-ix: 10.255.0.5 is not a global address, so it is not published.
```
