import "@fontsource/montserrat/600.css";
import "@fontsource/montserrat/700.css";
import "@fontsource/montserrat/800.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/noto-sans-kr/400.css";
import "@fontsource/noto-sans-kr/500.css";
import "@fontsource/noto-sans-kr/700.css";
import "katex/dist/katex.min.css";
import "./styles.css";
import { lazy, StrictMode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Route, Routes, useLocation, useParams } from "react-router";
import { AppProvider } from "./data";
import { Gallery } from "./Gallery";
import { Reader } from "./Reader";
import { Sync } from "./Sync";
import { DropZone } from "./ui";

// Removed from the public build: __LOCAL__ is the constant false there, so the import is dead code.
const Manage = __LOCAL__ ? lazy(() => import("./Manage")) : null;
// Feedback toolbar for `npm run dev` only. import.meta.env.DEV is false in every `vite build`, so no build ships it.
const Agentation = import.meta.env.DEV && __LOCAL__ ? lazy(() => import("agentation").then((m) => ({ default: m.Agentation }))) : null;

/** Re-renders on every route change: HashRouter navigates with pushState, which fires no hashchange event. */
function Feedback() {
  useLocation();
  return Agentation && <Suspense fallback={null}><Agentation useHashLocation endpoint="http://localhost:4747" /></Suspense>;
}

/** A fresh Reader per paper, so nothing from the previous paper renders under the new id. */
function ReaderRoute() {
  const { id } = useParams();
  return <Reader key={id} />;
}

function ScrollTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname.startsWith("/manage") || pathname === "/sync") window.scrollTo(0, 0); // the gallery and reader restore their own position
  }, [pathname]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HashRouter>
      <AppProvider>
        <ScrollTop />
        <Routes>
          <Route path="/" element={<Gallery />} />
          <Route path="/read/:id" element={<ReaderRoute />} />
          {Manage && <Route path="/manage/:tab?" element={<Suspense fallback={null}><Manage /></Suspense>} />}
          {!__LOCAL__ && <Route path="/sync" element={<Sync />} />}
          <Route path="*" element={<Gallery />} />
        </Routes>
        {__LOCAL__ && <DropZone />}
        {Agentation && <Feedback />}
      </AppProvider>
    </HashRouter>
  </StrictMode>,
);
