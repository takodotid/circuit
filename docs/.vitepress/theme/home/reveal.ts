export class Reveal {
    private static readonly ABOVE_BOTTOM_OF_WINDOW = "0px 0px -12% 0px";

    static onScroll(page: HTMLElement): () => void {
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};

        const observer = new IntersectionObserver(
            (entries) => {
                for (const { isIntersecting, target } of entries) {
                    if (!isIntersecting) continue;

                    target.classList.replace("waiting", "shown");
                    observer.unobserve(target);
                }
            },
            { rootMargin: Reveal.ABOVE_BOTTOM_OF_WINDOW }
        );

        for (const part of page.querySelectorAll("[data-reveal]")) {
            const isInFirstView = part.getBoundingClientRect().top < window.innerHeight;
            if (isInFirstView) continue;

            part.classList.add("waiting");
            observer.observe(part);
        }

        return () => observer.disconnect();
    }
}
