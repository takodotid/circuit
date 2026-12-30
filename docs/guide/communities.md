---
description: Tag your routes and accept requests from customers with BGP large communities. You write the scheme one time for the full network.
---

# BGP communities

A community is a label on a route. Circuit uses BGP large communities, which have the format `asn:code:value` (RFC 8092). A community has one of two functions (RFC 8195):

- **A tag** shows where a route comes from, such as "learned from a transit" or "learned in Frankfurt".
- **A request** comes from a customer, such as "do not send this route to Cogent", "prepend two times", or "blackhole this route".

## 1. Write the scheme one time, in `circuit.ts`

Write only the options that you want.

```ts
// circuit.ts
export const as64500 = circuit({
    asn: 64500,
    sites: {
        "fra-1": { number: 1, description: "Frankfurt, Equinix FR5" },
    },
    communities: {
        groups: {
            transit: { value: 1, description: "IP transit" },
            exchange: { value: 2, description: "Internet exchange" },
        },
        learned_from_group: { code: 1 },
        learned_at_site: { code: 2 },
        learned_from_as: { code: 3 },
        do_not_announce_to_as: { code: 100 },
        do_not_announce_to_group: { code: 101 },
        prepend: {
            once: { code: 201 },
            twice: { code: 202 },
            three_times: { code: 203 },
        },
        blackhole: { code: 666 },
    },
});
```

The table shows some of the communities in this scheme. The last number of a community is the `value` of a group, the `number` of a site, or an AS number.

`learned_from_group` and `do_not_announce_to_group` need `groups`. `learned_at_site` needs a `number` on each of your sites.

| Community        | Type    | Function                                |
| ---------------- | ------- | --------------------------------------- |
| `64500:1:1`      | tag     | learned from a transit                  |
| `64500:2:1`      | tag     | learned at site 1, `fra-1`              |
| `64500:3:6939`   | tag     | learned from AS6939, Hurricane Electric |
| `64500:100:174`  | request | do not send this route to AS174, Cogent |
| `64500:100:0`    | request | send this route to no neighbor          |
| `64500:101:1`    | request | send this route to no transit           |
| `64500:202:6939` | request | prepend two times to AS6939             |
| `64500:666:0`    | request | blackhole this route                    |

## 2. Put each neighbor in its groups

```ts
// sites/fra-1/edge-01.ts, in routing.bgp
neighbors: {
    "hurricane-electric": {
        address: "203.0.113.1",
        remote_as: 6939,
        role: "provider",
        import_policy: "transit-import",
        export_policy: "export",
        communities: { groups: ["transit"], blackhole: "6939:666" },
    },
},
```

`blackhole` is the community that the neighbor uses for blackhole routes. In this example, Hurricane Electric uses `6939:666`. If the neighbor does not accept blackhole routes, do not write this field.

If all the neighbors of a neighbor group use the same `communities`, write the field in the group.

## 3. Add the rules to each policy

```ts
// sites/fra-1/edge-01.ts, in routing
policies: {
    sanity: presets.bgp_sanity,
    "transit-import": [
        { call: "sanity" },
        { if: { prefix_set: "ours" }, then: "reject" },
        { communities: "import" },
        { set: { local_pref: 100 }, then: "accept" },
    ],
    export: [
        { communities: "export" },
        { description: "Our address space", if: { prefix_set: "ours" }, then: "accept" },
        { description: "All other routes", then: "reject" },
    ],
},
```

If you want to accept requests from a customer, write them in the import policy: `{ communities: "import", accept_requests: ["prepend", "blackhole"] }`.

## The effect of the rules

`{ communities: "import" }` changes the routes that a neighbor sends:

- Circuit removes each community of your AS, but keeps the requests in `accept_requests`.
- Circuit adds your tags: the groups of the neighbor, the site of the device, and the AS of the neighbor. If the neighbor is a customer, Circuit does not add the tag for the AS.
- If you accept `blackhole`, the device drops the traffic to each route that has this request.
- If you write `add_tags: false`, the routes keep the tags that they have, and Circuit adds no tags. Use this option for iBGP.

`{ communities: "export" }` obeys the requests when the device announces routes:

- If a route has the blackhole request, Circuit announces it with the `blackhole` community of the neighbor. If the neighbor has no `blackhole` community, Circuit does not announce the route to that neighbor.
- If a route has a do-not-announce request for this AS, for a group of the neighbor, or for all neighbors, Circuit does not announce it.
- If a route has a prepend request for this AS, Circuit prepends your AS.
- If the `role` of the neighbor is `customer`, Circuit ignores the requests about one AS.
- Circuit removes your communities from the route. If you write `keep_ours: true`, Circuit keeps all of them. If you write `send_tags: true`, Circuit keeps only the tags.

If the neighbor is an iBGP neighbor, the rule ignores all requests, and you must write `keep_ours`. To keep your communities on the routes in your network, write `keep_ours: true`.

## One policy, many neighbors

A request about one AS needs rules for that AS. If neighbors in more than one AS share a policy, Circuit divides the policy:

- Your policy keeps the shared rules.
- Each AS gets a policy with the name `<policy>-as<asn>`, such as `export-as6939`. This policy contains the rules for that AS, and then calls the shared policy.

You do not write these policies, but `circuit diff` shows them. If more than one AS shares a policy, write the `{ communities }` rule one time, as the first rule.

## Publish your communities

`circuit communities` prints each community of your scheme with its function. Looking glasses and bgp.tools can read this list. For the formats of the list, refer to [the circuit command](/reference/cli#communities).

To change the text for a group or an option, write a `description` on it. To change the text for one community, use `custom_descriptions` in the scheme, such as `{ "64500:2:1": "Learned in Frankfurt" }`.
