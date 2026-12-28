import { render } from "solid-js/web";
import App from "./App";
import "./styles.css";

document.addEventListener("contextmenu", (event) => event.preventDefault());

render(() => <App />, document.getElementById("root")!);
