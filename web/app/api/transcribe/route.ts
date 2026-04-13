import { NextRequest, NextResponse } from "next/server";
import { openai, TRANSCRIBE_MODEL } from "@/lib/openai";

// Chrome拡張からの fetch は host_permissions で CORS を回避するが、
// OPTIONS プリフライトにも応答しておく（curl等でのテスト用）
export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin":  "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export async function POST(req: NextRequest) {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "リクエストの解析に失敗しました" }, { status: 400 });
  }

  const audioFile = formData.get("audio");
  if (!(audioFile instanceof File)) {
    return NextResponse.json({ error: "音声ファイルがありません" }, { status: 400 });
  }

  try {
    const result = await openai.audio.transcriptions.create({
      model: TRANSCRIBE_MODEL,
      file: audioFile,
      language: "ja",
    });

    return NextResponse.json({ text: result.text });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[/api/transcribe] OpenAI error:", message);

    return NextResponse.json(
      { error: "文字起こしに失敗しました。APIキーと音声データを確認してください。" },
      { status: 500 }
    );
  }
}
