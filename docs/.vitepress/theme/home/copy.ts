import { ref } from "vue";

const copied = ref("");
const COPIED_TIME = 1500;

export function useCopy() {
    async function copy(command: string) {
        await navigator.clipboard.writeText(command);
        copied.value = command;
        setTimeout(() => (copied.value = ""), COPIED_TIME);
    }

    return { copied, copy };
}
