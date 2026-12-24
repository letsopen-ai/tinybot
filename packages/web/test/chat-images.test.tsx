import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiImage } from "@tinybots/protocol";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { FakeLiveServer } from "./fake-live";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

function image(overrides: Partial<ApiImage> = {}): ApiImage {
  return {
    id: "img_1",
    mimeType: "image/png",
    width: 1200,
    height: 800,
    source: "computer",
    sourceLabel: "mbp",
    createdAt: 10,
    ...overrides,
  };
}

function serverWithImage(messageImages: ApiImage[], text = "") {
  const server = new FakeLiveServer();
  server.connections[0] = {
    ...server.connections[0]!,
    status: "ready",
    config: { gatewayId: "gw", modelId: "fake-model" },
  };
  server.bots.push({
    id: "bot_1",
    name: "Sunny",
    themeColor: "apricot",
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
    autoMemory: true,
    computerMode: "auto",
    pinnedMachineId: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const session = {
    id: "sess_1",
    botId: "bot_1",
    title: "Screenshot",
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  server.sessions.set("bot_1", [session]);
  server.messages.set("sess_1", [
    {
      id: "assistant_1",
      sessionId: session.id,
      role: "assistant",
      text,
      images: messageImages,
      createdAt: 2,
    },
  ]);
  return { server, session };
}

function renderLive(server: FakeLiveServer, storage = memoryStorage()) {
  const store = createAppStore({ transport: server, storage });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

async function waitReady(): Promise<void> {
  await screen.findByRole("button", { name: "App settings" });
}

function stubImageFetch(handler: () => Promise<Response> | Response) {
  const fetchMock = vi.fn(() => Promise.resolve(handler()));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function imageResponse(bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])): Response {
  return new Response(bytes, {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

describe("images in chat", () => {
  it("renders a stored image on reload, opens full size and returns focus", async () => {
    const { server } = serverWithImage([image()], "Here is the screenshot.");
    const fetchMock = stubImageFetch(() => imageResponse());
    const first = renderLive(server);
    await waitReady();
    const open = await screen.findByRole("button", { name: "Open image: Screenshot from mbp" });
    expect(screen.getByText("Here is the screenshot.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots/bot_1/images/img_1",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    expect(screen.getByAltText("Screenshot from mbp")).toBeTruthy();

    await first.user.click(open);
    let viewer = await screen.findByRole("dialog", { name: "Screenshot from mbp" });
    const full = within(viewer).getByAltText("Screenshot from mbp") as HTMLImageElement;
    const fittedWidth = Number.parseFloat(full.style.width);
    expect(fittedWidth).toBeLessThan(1200);
    expect(within(viewer).getByText(/^\d+%$/)).toBeTruthy();
    const toggle = within(viewer).getByRole("button", { name: "Show image at full size" });
    await first.user.click(toggle);
    expect(full.style.width).toBe("1200px");
    expect(within(viewer).getByText("100%")).toBeTruthy();
    await first.user.click(within(viewer).getByRole("button", { name: "Fit image to window" }));
    expect(full.style.width).toBe(`${Math.round(fittedWidth)}px`);
    await first.user.click(within(viewer).getByRole("button", { name: "Zoom in" }));
    expect(Number.parseFloat(full.style.width)).toBeGreaterThan(fittedWidth);
    await first.user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(open);

    await first.user.click(open);
    viewer = await screen.findByRole("dialog", { name: "Screenshot from mbp" });
    await first.user.click(within(viewer).getByRole("button", { name: "Close image" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await first.user.click(open);
    viewer = await screen.findByRole("dialog", { name: "Screenshot from mbp" });
    fireEvent.click(viewer);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    first.unmount();
    renderLive(server);
    await screen.findByRole("button", { name: "Open image: Screenshot from mbp" });
  });

  it("traps focus in the viewer and keeps it when the chat re-renders", async () => {
    const { server, session } = serverWithImage([image()]);
    stubImageFetch(() => imageResponse());
    const { user } = renderLive(server);
    await waitReady();
    await user.click(await screen.findByRole("button", { name: "Open image: Screenshot from mbp" }));
    const viewer = await screen.findByRole("dialog", { name: "Screenshot from mbp" });
    const zoom = within(viewer).getByRole("button", { name: "Zoom in" });
    await user.click(zoom);
    expect(document.activeElement).toBe(zoom);

    server.emit("bot_1", {
      type: "session.message",
      sessionId: session.id,
      message: {
        id: "msg_rerender",
        sessionId: session.id,
        role: "user",
        text: "Keep the viewer open",
        createdAt: 30,
      },
    });
    await waitFor(() => expect(screen.getByText("Keep the viewer open")).toBeTruthy());
    expect(screen.getByRole("dialog", { name: "Screenshot from mbp" })).toBe(viewer);
    expect(document.activeElement).toBe(zoom);

    for (let index = 0; index < 6; index += 1) {
      await user.tab();
      expect(viewer.contains(document.activeElement)).toBe(true);
    }
  });

  it("shows an image-only reply with a caption and keeps the reserved aspect ratio", async () => {
    const { server } = serverWithImage(
      [image({ caption: "Calculator, three plus four", width: 390, height: 844 })],
      "",
    );
    stubImageFetch(() => imageResponse());
    const { user } = renderLive(server);
    await waitReady();
    const open = await screen.findByRole("button", {
      name: "Open image: Calculator, three plus four",
    });
    expect(screen.getByText("Calculator, three plus four")).toBeTruthy();
    const frame = open.parentElement as HTMLElement;
    expect(frame.style.aspectRatio).toBe("390 / 844");
    expect(frame.style.maxWidth).toBe("390px");
    expect(within(screen.getByRole("log")).getByText("Calculator, three plus four")).toBeTruthy();
    await user.click(open);
    expect(await screen.findByRole("dialog", { name: "Calculator, three plus four" })).toBeTruthy();
  });

  it("renders several images and uses the connector label in alt text", async () => {
    const { server } = serverWithImage([
      image({ id: "img_a", caption: "Before" }),
      image({ id: "img_b", source: "connector", sourceLabel: "Files connector" }),
      image({ id: "img_c", sourceLabel: "winbox", width: 400, height: 900 }),
    ]);
    const fetchMock = stubImageFetch(() => imageResponse());
    renderLive(server);
    await waitReady();
    await screen.findByRole("button", { name: "Open image: Before" });
    expect(screen.getByAltText("Image from Files connector")).toBeTruthy();
    expect(screen.getByAltText("Screenshot from winbox")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("shows a missing image as no longer available", async () => {
    const { server } = serverWithImage([image()]);
    stubImageFetch(() => new Response(null, { status: 404 }));
    renderLive(server);
    await waitReady();
    await screen.findByText("This image is no longer available.");
    expect(screen.queryByRole("button", { name: /Open image/ })).toBeNull();
  });

  it("shows a failed image with Retry and recovers", async () => {
    const { server } = serverWithImage([image()]);
    let attempts = 0;
    stubImageFetch(() => {
      attempts += 1;
      return attempts === 1 ? new Response(null, { status: 500 }) : imageResponse();
    });
    const { user } = renderLive(server);
    await waitReady();
    await screen.findByText("The image could not be loaded.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Open image: Screenshot from mbp" });
    expect(attempts).toBe(2);
  });

  it("adds an image live during the run and does not duplicate it in the saved reply", async () => {
    const { server, session } = serverWithImage([]);
    const fetchMock = stubImageFetch(() => imageResponse());
    const { user } = renderLive(server);
    await waitReady();
    const shown = image({ id: "img_live" });
    server.emit("bot_1", {
      type: "run.image",
      sessionId: session.id,
      runId: "run_live",
      image: shown,
    });
    const liveOpen = await screen.findByRole("button", {
      name: "Open image: Screenshot from mbp",
    });
    await user.click(liveOpen);
    const viewer = await screen.findByRole("dialog", { name: "Screenshot from mbp" });
    server.emit("bot_1", {
      type: "session.message",
      sessionId: session.id,
      message: {
        id: "assistant_live",
        sessionId: session.id,
        role: "assistant",
        text: "",
        images: [shown],
        runId: "run_live",
        createdAt: 20,
      },
    });
    server.emit("bot_1", {
      type: "run.finished",
      sessionId: session.id,
      runId: "run_live",
      status: "done",
      message: {
        id: "assistant_live",
        sessionId: session.id,
        role: "assistant",
        text: "",
        images: [shown],
        runId: "run_live",
        createdAt: 20,
      },
    });
    expect(screen.getByRole("dialog", { name: "Screenshot from mbp" })).toBe(viewer);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Open image: Screenshot from mbp" })).toHaveLength(
        1,
      ),
    );
  });
});
