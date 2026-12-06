import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { SourceTextModule, SyntheticModule, createContext } from "node:vm";

// Run with Node 24: node --experimental-vm-modules --test web/src/services/api/image.test.mjs
// Load the actual request entry points, channel selection and file conversion without
// installing UI dependencies. Only storage, external services and UI state are mocked.
async function loadImageAPI(token, fetch) {
    const unexpected = () => {
        throw new Error("Unexpected external service call");
    };
    const mocks = {
        axios: { default: { isAxiosError: () => false } },
        nanoid: { nanoid: () => "mock-image-id" },
        react: { useMemo: unexpected },
        zustand: { create: () => () => ({}) },
        "zustand/middleware": { persist: (initializer) => initializer },
        "@/stores/use-user-store": { useUserStore: { getState: () => ({ token, hydrateUser: async () => {} }) } },
        "@/services/api/request": { apiGet: unexpected },
        "@/services/api/autodl": { fetchAutoDLWorkflows: unexpected },
        "@/services/api/channel-parameter-translation": {
            findParameterTranslation: async () => null,
            executeParameterTranslation: unexpected,
            normalizeTranslationAspectRatio: unexpected,
            translationBody: unexpected,
            translationHeaders: unexpected,
        },
        "@/services/image-storage": {
            autoSyncImage: async () => null,
            resolveImageUrl: unexpected,
            imageToDataUrl: async (image) => {
                if (image.name === "first.png") await new Promise((resolve) => setImmediate(resolve));
                return image.dataUrl;
            },
        },
    };
    const root = new URL("../../", import.meta.url);
    const context = createContext({
        FormData,
        File,
        Blob,
        Response,
        Headers,
        URL,
        URLSearchParams,
        Uint8Array,
        TextDecoder,
        TextEncoder,
        AbortController,
        AbortSignal,
        DOMException,
        atob,
        btoa,
        fetch,
        console,
        setTimeout,
        clearTimeout,
        window: { setTimeout, clearTimeout },
    });
    const modules = new Map();
    function load(specifier, parent = import.meta.url) {
        const url = specifier.startsWith("@/") ? new URL(specifier.slice(2), root) : new URL(specifier, parent);
        if (!url.pathname.endsWith(".ts")) url.pathname += ".ts";
        const alias = url.href.startsWith(root.href) ? "@/" + url.href.slice(root.href.length, -3) : specifier;
        const mock = mocks[specifier] || mocks[alias];
        const key = mock ? alias : url.href;
        if (!modules.has(key)) {
            modules.set(
                key,
                mock
                    ? new SyntheticModule(
                          Object.keys(mock),
                          function () {
                              for (const [name, value] of Object.entries(mock)) this.setExport(name, value);
                          },
                          { context },
                      )
                    : new SourceTextModule(stripTypeScriptTypes(readFileSync(url, "utf8")), { context, identifier: url.href }),
            );
        }
        return modules.get(key);
    }
    const api = load("./image.ts");
    await api.link((specifier, parent) => load(specifier, parent.identifier));
    await api.evaluate();
    return { api: api.namespace, defaults: load("@/stores/use-config-store").namespace.defaultConfig };
}

const fixtures = [
    { name: "first.png", type: "image/png", bytes: Buffer.from("89504e470d0a1a0a000102ff", "hex") },
    { name: "second.jpg", type: "image/jpeg", bytes: Buffer.from("ffd8ffdb00030201ff", "hex") },
];
const scenarios = [
    { protocol: "openai", model: "gpt-image-1", array: true },
    { protocol: "openai", model: "  GPT-IMAGE-2  ", array: true },
    { protocol: "openai", model: "other-image-model", array: false },
    { protocol: "openai", model: "gpt-image", array: false },
    { protocol: "grok2api", model: "gpt-image-1", array: false },
];

for (const entry of ["requestEdit", "createCanvasImageTask"]) {
    for (const scenario of scenarios) {
        for (const count of [1, 2]) {
            test(`${entry}: ${scenario.protocol} / ${scenario.model} / ${count} reference(s)`, async () => {
                const task = entry === "createCanvasImageTask";
                const expectedFiles = fixtures.slice(0, count);
                const references = expectedFiles.map((file) => ({ ...file, id: file.name, dataUrl: `data:${file.type};base64,${file.bytes.toString("base64")}` }));
                const calls = [];
                const { api, defaults } = await loadImageAPI(task ? "mock-token" : "", async (url, init) => {
                    calls.push({ url, init });
                    return Response.json(task ? { code: 0, data: { id: "task", status: "queued" } } : { data: [{ b64_json: fixtures[0].bytes.toString("base64") }] });
                });
                const channel = { id: "channel", protocol: scenario.protocol, models: [scenario.model], baseUrl: "https://mock.invalid", apiKey: "mock-key", name: "mock" };
                const config = {
                    ...defaults,
                    model: scenario.model,
                    imageModel: scenario.model,
                    imageChannelId: "channel",
                    activeChannelId: "channel",
                    channelMode: task ? "remote" : "local",
                    localChannels: [channel],
                    publicChannels: [channel],
                    count: "2",
                    quality: "high",
                    size: "1024x1024",
                    imageOutputFormat: "png",
                    responseFormatB64Json: "true",
                    systemPrompts: { ...defaults.systemPrompts, image: "system" },
                };
                await api[entry](config, "prompt", references, { nodeId: "node", sourceId: "source", clientTaskId: "task" });
                assert.equal(calls.length, 1);
                const [{ url, init }] = calls;
                assert.equal(url, task ? "/api/v1/canvas/image-tasks" : "https://mock.invalid/v1/images/edits");
                assert.equal(init.method, "POST");
                assert.equal(new Headers(init.headers).has("Content-Type"), false);
                assert.equal(new Headers(init.headers).get("Authorization"), task ? "Bearer mock-token" : "Bearer mock-key");
                // Serialize the real outgoing body, then parse it as a multipart receiver would.
                const request = new Request(new URL(url, "https://mock.invalid"), init);
                const contentType = request.headers.get("content-type");
                assert.match(contentType, /^multipart\/form-data; boundary=/);
                const bytes = await request.arrayBuffer();
                const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
                const files = [...form.entries()].filter(([, value]) => typeof value !== "string");
                const field = scenario.array && count > 1 ? "image[]" : "image";
                assert.deepEqual(
                    files.map(([name]) => name),
                    Array(count).fill(field),
                );
                assert.equal(form.has(field === "image[]" ? "image" : "image[]"), false);
                for (const [index, [, file]] of files.entries()) {
                    assert.equal(file.name, expectedFiles[index].name);
                    assert.equal(file.type, expectedFiles[index].type);
                    assert.deepEqual(Buffer.from(await file.arrayBuffer()), expectedFiles[index].bytes);
                }
                assert.deepEqual(Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === "string")), {
                    model: scenario.model,
                    prompt: "system\r\n\r\nprompt",
                    size: "1024x1024",
                    quality: "high",
                    output_format: "png",
                    response_format: "b64_json",
                    ...(task
                        ? {
                              _canvas_endpoint: "/images/edits",
                              _canvas_source: "canvas",
                              _canvas_node_id: "node",
                              _canvas_source_id: "source",
                              _canvas_task_id: "task",
                              _canvas_prompt: "prompt",
                              _canvas_channel_id: "channel",
                          }
                        : { n: "2" }),
                });
            });
        }
    }
}
