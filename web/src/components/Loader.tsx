import { LogoMark } from "./LogoMark";

/**
 * 読み込み中の印。ロゴの輪・中心・線・点が順に現れる。
 * 少し待ってから出す（すぐ読み終わるときは一瞬も見せない）。index.html の起動時の表示と同じ形と拍。
 */
export function Loader({ label = "相関図を用意しています" }: { label?: string }) {
  return (
    <div className="loader" role="status" aria-live="polite">
      <LogoMark size={64} animated />
      <p className="loader__text">{label}</p>
    </div>
  );
}
