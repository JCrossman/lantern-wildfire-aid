import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { MerchantApp } from "./merchant/MerchantApp";
import { GovApp } from "./gov/GovApp";

const isGov = location.pathname === "/gov" || location.pathname.startsWith("/gov/");
document.title = isGov ? "Program dashboard | Lantern Pay (prototype)" : "Merchant | Lantern Pay (prototype)";
if (!isGov && "serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
createRoot(document.getElementById("root")!).render(<StrictMode>{isGov ? <GovApp /> : <MerchantApp />}</StrictMode>);
