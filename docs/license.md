---
description: A summary of the license of Circuit, the maintainers, and the open source projects that Circuit uses.
---

<script setup>
import circuit from "../package.json";
</script>

# License and credits

The license of Circuit is the [Business Source License 1.1](https://github.com/takodotid/circuit/blob/main/LICENSE).

| Who                               | Permitted use                                                      |
| --------------------------------- | ------------------------------------------------------------------ |
| All organizations and persons     | Copy, change, share, and use Circuit, but not in production        |
| A small organization or person    | Also use Circuit in production, without a commercial license       |
| Each other organization or person | Also use Circuit in production, but only with a commercial license |

An organization or a person is small if these two conditions are true for the last 12 months:

- The gross revenue was a maximum of USD 100,000.
- The funds raised were a maximum of USD 100,000. These funds include debt and equity.

Each limit is for the total of you and all your affiliates.

Four years after the publication of a version, the license of that version changes to the Apache License 2.0.

Each copy must include the `LICENSE` file. This rule applies to changed copies and to copies without changes.

To get a commercial license, write to [legal@tako.id](mailto:legal@tako.id).

This page is only a summary. The `LICENSE` file is the legal text. If this page and the `LICENSE` file do not agree, obey the `LICENSE` file.

## Credits

The {{ circuit.author.name }} is the maintainer of Circuit. The email address is <a :href="`mailto:${circuit.author.email}`">{{ circuit.author.email }}</a>.

### Contributors

<ul>
    <li v-for="person in circuit.contributors" :key="person.name">
        <a :href="person.url">{{ person.name }}</a>
    </li>
</ul>

### Software that Circuit uses

Circuit uses these open source projects:

- [Bun](https://bun.sh) runs Circuit, and [TypeScript](https://www.typescriptlang.org) is its language.
- [ssh2](https://github.com/mscdex/ssh2) connects to the devices.
- [`unixcrypt`](https://github.com/markusberg/unixcrypt) makes the password hashes for EOS.
- [Commander](https://github.com/tj/commander.js) and [Clack](https://github.com/bombshell-dev/clack) are the base of the `circuit` command and its prompts.
- [Prettier](https://prettier.io) formats the files for `circuit fmt`.
- [Vue](https://vuejs.org), [Vite](https://vite.dev), and [Cytoscape.js](https://js.cytoscape.org) are the base of Circuit Studio.
- [`noble-ciphers`](https://github.com/paulmillr/noble-ciphers) and [`noble-hashes`](https://github.com/paulmillr/noble-hashes) of Paul Miller decrypt the secrets in Studio.
- [VitePress](https://vitepress.dev) makes this website.
- The [looking glass of the NLNOG Ring](https://github.com/NLNOG/lg.ring.nlnog.net) gives the format for the community catalog.

### Networks in the samples

The documentation and the examples use the names and the AS numbers of real companies as customers. These are only samples. The companies are not customers of the authors of Circuit, and the samples do not show their real networks. If a company does not want to be in the samples, it can [open an issue](https://github.com/takodotid/circuit/issues). The authors will then replace the company.

| Network             | AS       | Country    |
| ------------------- | -------- | ---------- |
| Terramix            | AS274016 | Costa Rica |
| Elemech Contractors | AS329604 | Botswana   |
| Novaram             | AS34165  | Denmark    |
| iGP Tech            | AS43023  | Croatia    |
| Sea Gem             | AS135975 | Vietnam    |
| Aluxis              | AS402237 | Canada     |
| El Boldo            | AS27776  | Chile      |
