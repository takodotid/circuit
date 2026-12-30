/** Git sets these variables in a hook, and they send each git command to the repository of that hook. */
export function removeGitVariables(): void {
    for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
}
