import { useEffect } from "react";
import { CompareView } from "./components/CompareView";
import { DirCompareView } from "./components/DirCompareView";
import { SinglePreviewView } from "./components/SinglePreviewView";
import { StartView } from "./components/StartView";
import { useCompareStore } from "./store/compare";

export default function App() {
  const phase = useCompareStore((s) => s.phase);
  const mode = useCompareStore((s) => s.mode);
  const summary = useCompareStore((s) => s.summary);
  const dirResult = useCompareStore((s) => s.dirResult);
  const singlePreview = useCompareStore((s) => s.singlePreview);
  const initTheme = useCompareStore((s) => s.initTheme);

  useEffect(() => {
    initTheme();
  }, [initTheme]);

  if (phase !== "error" && mode === "single" && singlePreview) {
    return <SinglePreviewView />;
  }
  if (phase !== "error" && mode === "file" && summary) {
    return <CompareView />;
  }
  if (phase !== "error" && mode === "dir" && dirResult) {
    return <DirCompareView />;
  }
  return <StartView />;
}
