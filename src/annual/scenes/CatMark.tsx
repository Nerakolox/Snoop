import snoopIcon from "../../assets/snoop-icon-64.png";

export function CatMark({ size = 22 }: { size?: number }) {
  return <img src={snoopIcon} alt="" draggable={false} width={size} height={size} style={{ display: "block" }} />;
}
