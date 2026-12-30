import { createApp } from "vue";
import App from "./App.vue";
import { OldAddress } from "./lib/old-address";
import { connect } from "./lib/store";
import { studioRouter } from "./router";
import "./style.css";

const pathOfOldBookmark = location.pathname === "/" ? OldAddress.path(location.hash) : undefined;
if (pathOfOldBookmark) history.replaceState(history.state, "", pathOfOldBookmark);

createApp(App).use(studioRouter()).mount("#app");
connect();
