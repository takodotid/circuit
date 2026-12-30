---
description: Keep the records of your network on PeeringDB the same as your project, for each internet exchange.
---

# PeeringDB

`circuit sync peeringdb` updates the connections of your network to each exchange on [PeeringDB](https://www.peeringdb.com). On PeeringDB, each connection is a record. For the plan, for CI, and for projects with more than one network, refer to [How sync works](/integrations/).

## Data

Circuit makes one record for each port or interface with a `peeringdb_ixlan` in its `exchange`:

| On PeeringDB          | From your project                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Speed                 | `exchange.speed`, in Mbit/s                                                                                      |
| IPv4 and IPv6 address | The first global IPv4 address and the first global IPv6 address of the interface                                 |
| Route server peer     | "Yes", if a BGP neighbor on the subnet of the interface has `role: "rs"`. The role can also come from its group. |

## Changes and deletions

- **New records.** Circuit adds each record that PeeringDB does not have.
- **Changed records.** Circuit changes each record that is different, but not its `operational` flag.
- **No deletions.** Circuit does not delete a record. If a record is not in your project, the plan shows it below "Circuit does not change these items". You can remove the record manually.

The plan also shows these items in that list:

- A private address or a shared address, because Circuit publishes only global addresses. Circuit does not send a record without a global address.
- An `exchange` without `peeringdb_ixlan`.

## Before you start

1. **Network.** Make sure that your network is on PeeringDB. Circuit adds records to your network. It does not add the network.
2. **API key.** On PeeringDB, make an API key in your profile, with write access to your network.
3. **Exchange LAN.** Find the ID of each exchange LAN on the page of the exchange on PeeringDB. The name of this ID is `ixlan_id`.

## Configuration

PeeringDB needs the `asn` of your network:

```ts
// circuit.ts
asn: 64500,
integrations: {
    peeringdb: { api_key: secret("PEERINGDB_API_KEY") },
},
```

Then add the `exchange` to the interface that connects to the exchange:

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

Write your real addresses. The addresses on this page are for documentation, and Circuit does not publish them.

Then set the key:

```sh
circuit secrets set PEERINGDB_API_KEY
```

## Sync PeeringDB

`circuit sync peeringdb` shows a plan such as this one, and then a prompt:

```
PeeringDB (AS64500): 2 change(s)
  + DE-CIX Frankfurt: 25000 Mbit/s, route server yes, 192.0.2.10, 2001:db8:ffff::10
  ~ AMS-IX (edge-01 ams-ix)
      speed: 10000 to 100000 Mbit/s

Circuit does not change these items:
  edge-02 nl-ix: Circuit does not publish 10.255.0.5, because it is not a global address.
  LINX LON1 (203.0.113.99) is on PeeringDB, but not in the project. If you do not use this exchange, remove the record there manually.
```
