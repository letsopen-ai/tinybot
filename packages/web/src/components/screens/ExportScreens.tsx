import { Icon } from "../Icon";

export function ExportScreen() {
  return (
    <>
      <h3>What is in the file</h3>
      <div className="item exportContents">
        <ul>
          <li>
            <b>Chats</b> as Markdown and JSON, one file per chat under its bot’s folder
          </li>
          <li>
            <b>Bots</b> with their settings: name, colour, selected model connection and model,
            automatic memory and pin
          </li>
          <li>
            <b>Memories</b> with scope, kind, text and timestamps
          </li>
          <li>
            <b>Routines</b> with schedule, time zone, prompt, state and last result
          </li>
          <li>
            <b>Machine notes</b> with their computer and authoring bot
          </li>
        </ul>
        <p>Secrets, device data, connection keys and tokens are never included.</p>
      </div>
      <a className="pill primary wide exportDownload" href="/api/export" download>
        <Icon name="up" size={17} />
        Download export
      </a>
    </>
  );
}
