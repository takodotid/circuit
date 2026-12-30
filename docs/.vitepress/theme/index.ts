import DefaultTheme from "vitepress/theme";
import type { Theme } from "vitepress";
import { nextTick } from "vue";
import type { Component } from "vue";
import AcademyHome from "./academy/AcademyHome.vue";
import AcademyLayout from "./academy/AcademyLayout.vue";
import CodeView from "./academy/CodeView.vue";
import Graduates from "./academy/Graduates.vue";
import LevelCheck from "./academy/LevelCheck.vue";
import Quiz from "./academy/Quiz.vue";
import StepThrough from "./academy/StepThrough.vue";
import SvgDevice from "./academy/SvgDevice.vue";
import Term from "./academy/Term.vue";
import TryIt from "./academy/TryIt.vue";
import DevicePanel from "./diagrams/DevicePanel.vue";
import FlowDiagram from "./diagrams/FlowDiagram.vue";
import InstallTabs from "./diagrams/InstallTabs.vue";
import MenuDiagram from "./diagrams/MenuDiagram.vue";
import ProjectMap from "./diagrams/ProjectMap.vue";
import SecretsDiagram from "./diagrams/SecretsDiagram.vue";
import Home from "./home/Home.vue";
import "./style.css";
import "./academy/academy.css";
import "./diagrams/diagram.css";

const SHARED = {
    AcademyHome,
    CodeView,
    DevicePanel,
    FlowDiagram,
    Graduates,
    InstallTabs,
    MenuDiagram,
    ProjectMap,
    SecretsDiagram,
    LevelCheck,
    Quiz,
    StepThrough,
    SvgDevice,
    Term,
    TryIt,
};

type Shared = typeof SHARED;

declare module "vue" {
    interface GlobalComponents extends Shared {}
}

const academyWidgets = import.meta.glob<{ default: Component }>("./academy/widgets/*.vue", { eager: true });

async function fadeInPageContent() {
    await nextTick();

    const content = document.querySelector(".VPDoc .content-container");
    if (!content || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    content.animate(
        [
            { opacity: 0, transform: "translateY(8px)" },
            { opacity: 1, transform: "none" },
        ],
        { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
    );
}

export default {
    extends: DefaultTheme,
    Layout: AcademyLayout,
    enhanceApp({ app, router }) {
        app.component("Home", Home);

        for (const [name, component] of Object.entries(SHARED)) {
            app.component(name, component);
        }

        for (const [file, widget] of Object.entries(academyWidgets)) {
            app.component(file.replace(/^.*\/|\.vue$/g, ""), widget.default);
        }

        if (typeof window === "undefined") return;

        const after = router.onAfterRouteChange;
        router.onAfterRouteChange = async (to) => {
            await after?.(to);
            await fadeInPageContent();
        };
    },
} satisfies Theme;
