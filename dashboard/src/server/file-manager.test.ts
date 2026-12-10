import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { before, test } from "node:test";

import { MAX_UPLOAD_BYTES } from "../shared/file-manager.ts";

import { ApiError } from "./api-error.ts";
import { FileManager, hasSignature, listManagedFiles, type PdfConverter, type UploadQuery } from "./file-manager.ts";

const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);
const TIFF = Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), Buffer.alloc(64)]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

let mp3Dir = "";
let tmpDir = "";
const logs: string[] = [];
const conversions: Array<{ input: string; output: string; quality: string }> = [];

// 変換後の TIFF の中身は、入力 PDF の中身と画質で区別できるようにする
const fakeConverter: PdfConverter = async (input, output, quality) => {
    conversions.push({ input, output, quality });
    await writeFile(output, Buffer.concat([TIFF, Buffer.from(`q=${quality}`)]));
};

let manager: FileManager;

before(async () => {
    mp3Dir = await mkdtemp(path.join(tmpdir(), "fm-mp3-"));
    tmpDir = await mkdtemp(path.join(tmpdir(), "fm-tmp-"));
    manager = new FileManager({ mp3Dir, tmpDir }, fakeConverter, (message) => logs.push(message));
});

function query(kind: string, name: string, quality?: string): UploadQuery {
    return { kind, name, quality: quality ?? null };
}

function upload(q: UploadQuery, data: Buffer) {
    return manager.upload(q, data.length, Readable.from([data]));
}

async function rejectsWith(promise: Promise<unknown>, status: number): Promise<void> {
    await assert.rejects(promise, (error: unknown) => error instanceof ApiError && error.status === status);
}

test("hasSignature: 形式ごとの先頭バイトを判定する", () => {
    assert.equal(hasSignature(MP3, "mp3"), true);
    assert.equal(hasSignature(Buffer.from([0xff, 0xfb, 0x90, 0x00]), "mp3"), true);
    assert.equal(hasSignature(Buffer.from("RIFF"), "mp3"), false);
    assert.equal(hasSignature(PDF, "pdf"), true);
    assert.equal(hasSignature(Buffer.from("not a pdf"), "pdf"), false);
    assert.equal(hasSignature(TIFF, "tiff"), true);
    assert.equal(hasSignature(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]), "tiff"), true);
    assert.equal(hasSignature(Buffer.from("GIF89a"), "tiff"), false);
    assert.equal(hasSignature(Buffer.alloc(0), "tiff"), false);
});

test("upload: MP3 を保存し、一時ファイルを残さない", async () => {
    const result = await upload(query("mp3", "song.mp3"), MP3);
    assert.equal(result.ok, true);
    assert.equal(result.savedName, "song.mp3");
    assert.deepEqual(await readFile(path.join(mp3Dir, "song.mp3")), MP3);
    assert.deepEqual(await readdir(mp3Dir), ["song.mp3"]);
    assert.ok(logs.some((line) => line.startsWith("dashboard: upload kind=mp3 name=song.mp3")));
});

test("upload: 拡張子は小文字に揃え、.tif は .tiff で保存する", async () => {
    assert.equal((await upload(query("mp3", "Loud.MP3"), MP3)).savedName, "Loud.mp3");
    assert.equal((await upload(query("tmp", "scan.tif"), TIFF)).savedName, "scan.tiff");
    assert.deepEqual(await readFile(path.join(tmpDir, "scan.tiff")), TIFF);
    assert.equal(conversions.length, 0);
});

test("upload: PDF は選んだ画質で TIFF へ変換し、元の PDF は残さない", async () => {
    conversions.length = 0;
    const result = await upload(query("tmp", "doc.pdf", "superfine"), PDF);
    assert.equal(result.savedName, "doc.tiff");
    assert.equal(conversions.length, 1);
    assert.equal(conversions[0]?.quality, "superfine");
    assert.match((await readFile(path.join(tmpDir, "doc.tiff"))).toString("latin1"), /q=superfine$/);
    assert.deepEqual((await readdir(tmpDir)).sort(), ["doc.tiff", "scan.tiff"]);
});

test("upload: 画質を省略すると fine、不正な画質は 400", async () => {
    conversions.length = 0;
    await upload(query("tmp", "default.pdf"), PDF);
    assert.equal(conversions[0]?.quality, "fine");
    await rejectsWith(upload(query("tmp", "bad.pdf", "ultra"), PDF), 400);
    // PDF 以外では画質を使わないので、値は無視する
    assert.equal((await upload(query("tmp", "plain.tiff", "ultra"), TIFF)).savedName, "plain.tiff");
});

test("upload: 変換に失敗したら何も残さない", async () => {
    const failing = new FileManager(
        { mp3Dir, tmpDir },
        async () => {
            throw new ApiError("変換失敗", 422);
        },
        () => undefined,
    );
    const before = (await readdir(tmpDir)).sort();
    await rejectsWith(failing.upload(query("tmp", "broken.pdf"), PDF.length, Readable.from([PDF])), 422);
    assert.deepEqual((await readdir(tmpDir)).sort(), before);
});

test("upload: 変換が出力を作らず (または空で) 終了したら 422 で、何も残さない", async () => {
    const noOutput = new FileManager(
        { mp3Dir, tmpDir },
        async () => undefined,
        () => undefined,
    );
    const emptyOutput = new FileManager(
        { mp3Dir, tmpDir },
        async (_input, output) => writeFile(output, ""),
        () => undefined,
    );
    const before = (await readdir(tmpDir)).sort();
    await rejectsWith(noOutput.upload(query("tmp", "nothing.pdf"), PDF.length, Readable.from([PDF])), 422);
    await rejectsWith(emptyOutput.upload(query("tmp", "empty.pdf"), PDF.length, Readable.from([PDF])), 422);
    assert.deepEqual((await readdir(tmpDir)).sort(), before);
});

test("upload: 書き込めない保存先は、本文を読む前に 500 で拒否する", async (context) => {
    if (process.getuid?.() === 0) {
        context.skip("root は権限で拒否されない");
        return;
    }
    const readOnlyDir = await mkdtemp(path.join(tmpdir(), "fm-ro-"));
    await chmod(readOnlyDir, 0o555);
    const readOnly = new FileManager({ mp3Dir: readOnlyDir, tmpDir }, fakeConverter, () => undefined);
    const body = Readable.from([MP3]);
    await rejectsWith(readOnly.upload(query("mp3", "x.mp3"), MP3.length, body), 500);
    // 本文のストリームを壊さない (呼び出し側が読み捨てて応答を返せる)
    assert.equal(body.destroyed, false);
});

test("upload: 同名のファイルは 409 で上書きしない", async () => {
    await writeFile(path.join(mp3Dir, "keep.mp3"), "original");
    await rejectsWith(upload(query("mp3", "keep.mp3"), MP3), 409);
    assert.equal(await readFile(path.join(mp3Dir, "keep.mp3"), "utf8"), "original");
    // PDF の変換先 (同名の .tiff) が既にある場合も 409
    await rejectsWith(upload(query("tmp", "scan.pdf"), PDF), 409);
});

test("upload: 拡張子・名前・保存先の不正は 400 で、何も作らない", async () => {
    const before = (await readdir(mp3Dir)).sort();
    await rejectsWith(upload(query("mp3", "a.wav"), MP3), 400);
    await rejectsWith(upload(query("mp3", "a.pdf"), MP3), 400);
    await rejectsWith(upload(query("tmp", "a.mp3"), MP3), 400);
    await rejectsWith(upload(query("mp3", "../evil.mp3"), MP3), 400);
    await rejectsWith(upload(query("mp3", "sub/evil.mp3"), MP3), 400);
    await rejectsWith(upload(query("mp3", "日本語.mp3"), MP3), 400);
    await rejectsWith(upload(query("mp3", "with space.mp3"), MP3), 400);
    await rejectsWith(upload(query("mp3", ".mp3"), MP3), 400);
    await rejectsWith(upload(query("nope", "a.mp3"), MP3), 400);
    await rejectsWith(upload({ kind: null, name: null, quality: null }, MP3), 400);
    assert.deepEqual((await readdir(mp3Dir)).sort(), before);
});

test("upload: 中身が拡張子と一致しなければ 400 で破棄する", async () => {
    const before = (await readdir(mp3Dir)).sort();
    await rejectsWith(upload(query("mp3", "fake.mp3"), Buffer.from("this is text")), 400);
    await rejectsWith(upload(query("tmp", "fake.pdf"), TIFF), 400);
    await rejectsWith(upload(query("tmp", "fake.tiff"), PDF), 400);
    assert.deepEqual((await readdir(mp3Dir)).sort(), before);
    assert.equal(
        (await readdir(tmpDir)).some((name) => name.startsWith("fake")),
        false,
    );
    assert.equal(
        (await readdir(tmpDir)).some((name) => name.endsWith(".part")),
        false,
    );
});

test("upload: 長さが無い (411)・空 (400)・上限超過 (413) は本文を保存しない", async () => {
    await rejectsWith(manager.upload(query("mp3", "x.mp3"), undefined, Readable.from([MP3])), 411);
    await rejectsWith(manager.upload(query("mp3", "x.mp3"), 0, Readable.from([])), 400);
    await rejectsWith(manager.upload(query("mp3", "x.mp3"), MAX_UPLOAD_BYTES.mp3 + 1, Readable.from([])), 413);
    await rejectsWith(manager.upload(query("tmp", "x.pdf"), MAX_UPLOAD_BYTES.tmp + 1, Readable.from([])), 413);
    assert.equal((await readdir(mp3Dir)).includes("x.mp3"), false);
});

test("upload: 宣言した長さに満たない本文 (途中切断) は 400 で破棄する", async () => {
    await rejectsWith(manager.upload(query("mp3", "cut.mp3"), MP3.length + 10, Readable.from([MP3])), 400);
    assert.equal(
        (await readdir(mp3Dir)).some((name) => name.startsWith("cut") || name.endsWith(".part")),
        false,
    );
});

test("upload: 変換中に別の PDF を受けたら 429 で、終われば再び受け付ける", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const slow = new FileManager(
        { mp3Dir, tmpDir },
        async (_input, output) => {
            await gate;
            await writeFile(output, TIFF);
        },
        () => undefined,
    );
    const first = slow.upload(query("tmp", "slow1.pdf"), PDF.length, Readable.from([PDF]));
    // 1 件目が変換の枠を確保するまで待つ
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rejectsWith(slow.upload(query("tmp", "slow2.pdf"), PDF.length, Readable.from([PDF])), 429);
    // PDF 以外は変換の枠を使わないため受け付ける
    assert.equal((await slow.upload(query("tmp", "slow3.tiff"), TIFF.length, Readable.from([TIFF]))).ok, true);
    release();
    assert.equal((await first).savedName, "slow1.tiff");
    assert.equal((await slow.upload(query("tmp", "slow4.pdf"), PDF.length, Readable.from([PDF]))).ok, true);
});

test("list: 管理対象の拡張子・名前・通常ファイルだけを返す", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "fm-list-"));
    await writeFile(path.join(dir, "b.pdf"), "12345");
    await writeFile(path.join(dir, "a.tiff"), "1");
    await writeFile(path.join(dir, "c.TIF"), "1");
    await writeFile(path.join(dir, "d.txt"), "1");
    await writeFile(path.join(dir, "e f.pdf"), "1");
    await writeFile(path.join(dir, ".upload-1.part"), "1");
    await symlink(path.join(dir, "a.tiff"), path.join(dir, "link.tiff"));
    const files = await listManagedFiles(dir, "tmp");
    assert.deepEqual(
        files.map((file) => file.name),
        ["a.tiff", "b.pdf", "c.TIF"],
    );
    assert.equal(files[1]?.sizeBytes, 5);
    assert.equal(typeof files[1]?.modifiedAtMs, "number");
    assert.deepEqual(await listManagedFiles(path.join(dir, "missing"), "tmp"), []);
    // MP3 の置き場では PDF / TIFF は対象外
    assert.deepEqual(await listManagedFiles(dir, "mp3"), []);
});

test("delete: 複数のファイルをまとめて削除する", async () => {
    await writeFile(path.join(mp3Dir, "d1.mp3"), "1");
    await writeFile(path.join(mp3Dir, "d2.mp3"), "1");
    await writeFile(path.join(mp3Dir, "d3.mp3"), "1");
    const result = await manager.delete({ kind: "mp3", names: ["d1.mp3", "d2.mp3", "d3.mp3"] });
    assert.equal(result.ok, true);
    assert.deepEqual(result.deleted, ["d1.mp3", "d2.mp3", "d3.mp3"]);
    assert.deepEqual(result.failed, []);
    assert.equal(result.message, "3 件を削除しました");
    const rest = await readdir(mp3Dir);
    assert.equal(
        rest.some((name) => name.startsWith("d1") || name.startsWith("d2") || name.startsWith("d3")),
        false,
    );
});

test("delete: 一部が失敗しても残りは削除し、件ごとの結果を返す", async () => {
    await writeFile(path.join(tmpDir, "ok1.pdf"), "1");
    await writeFile(path.join(tmpDir, "ok2.tiff"), "1");
    await writeFile(path.join(tmpDir, "note.txt"), "対象外の拡張子");
    const result = await manager.delete({
        kind: "tmp",
        names: ["ok1.pdf", "missing.pdf", "note.txt", "ok2.tiff", "ok1.pdf"],
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.deleted, ["ok1.pdf", "ok2.tiff"]);
    assert.deepEqual(result.failed.map((failure) => failure.name).sort(), ["missing.pdf", "note.txt"]);
    assert.equal(result.message, "2 件を削除し、2 件は削除できませんでした");
    // 対象外の拡張子のファイルは残る
    assert.equal(await readFile(path.join(tmpDir, "note.txt"), "utf8"), "対象外の拡張子");
});

test("delete: パス区切り・上位ディレクトリ・シンボリックリンクは削除しない", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "fm-outside-"));
    await writeFile(path.join(outside, "secret.mp3"), "keep");
    await symlink(path.join(outside, "secret.mp3"), path.join(mp3Dir, "link.mp3"));
    const relative = path.relative(mp3Dir, path.join(outside, "secret.mp3"));
    const result = await manager.delete({ kind: "mp3", names: [relative, "../secret.mp3", "link.mp3", "/etc/passwd"] });
    assert.deepEqual(result.deleted, []);
    assert.equal(result.failed.length, 4);
    assert.equal(await readFile(path.join(outside, "secret.mp3"), "utf8"), "keep");
});

test("delete: 入力の不正は 400 (空・件数超過・型違い)", async () => {
    await rejectsWith(manager.delete(null), 400);
    await rejectsWith(manager.delete([]), 400);
    await rejectsWith(manager.delete({ kind: "etc", names: ["a.mp3"] }), 400);
    await rejectsWith(manager.delete({ kind: "mp3" }), 400);
    await rejectsWith(manager.delete({ kind: "mp3", names: [] }), 400);
    await rejectsWith(manager.delete({ kind: "mp3", names: [1] }), 400);
    await rejectsWith(manager.delete({ kind: "mp3", names: "a.mp3" }), 400);
    await rejectsWith(
        manager.delete({ kind: "mp3", names: Array.from({ length: 101 }, (_, index) => `f${index}.mp3`) }),
        400,
    );
    await rejectsWith(manager.delete({ kind: "mp3", names: ["x".repeat(300)] }), 400);
});
