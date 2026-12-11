import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas"
import * as fs from "fs"
import * as path from "path"
import sharp from "sharp"
import { FIELDS, CIRCLES, HEADER_BOXES } from "./fields"
import type { ExtractedFields } from "./extract"

const FONT_SIZE = 18
const BOX_HEIGHT = 32
const CIRCLE_RADIUS = 22
const CIRCLE_THICKNESS = 3

export type PrimaryStatus = "primary" | "secondary" | "none"
export type CarrierBox = "delta" | "dpo_cap" | "metlife" | "guardian" | "none"
export type HeaderFlag = "oon_auth" | "ok_for_hyg" | "col_pct" | "col_ded" | "col_dpo_cap" | "col_hyg" | "col_full_ucr" | "prev_col_pct_ded" | "fmx_col_pct_ded" | "pas_col_pct_ded" | "px_ex_freq" | "prob_d140_freq" | "bwx_freq" | "oon_ins_plan_red_box" | "incentive_plan_red_box" | "comps_freq" | "fluoride_freq"

export interface HeaderAnnotations {
  primaryStatus: PrimaryStatus
  carrier: CarrierBox
  flags: HeaderFlag[]
  cobAlertText?: string
  incentiveAlert?: boolean
  incentiveColor?: "red" | "black"
  orthoColor?: "red" | "black"
  hygSixMonthAlert?: boolean
  redFields?: string[]
  topNoticeText?: string
  topNoticeColor?: "red" | "black"
  bwxFreqAlert?: boolean
}

function strokeRoundedBox(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  box: { x: number; y: number; width: number; height: number }
) {
  const radius = 6
  const right = box.x + box.width
  const bottom = box.y + box.height
  ctx.beginPath()
  ctx.moveTo(box.x + radius, box.y)
  ctx.lineTo(right - radius, box.y)
  ctx.quadraticCurveTo(right, box.y, right, box.y + radius)
  ctx.lineTo(right, bottom - radius)
  ctx.quadraticCurveTo(right, bottom, right - radius, bottom)
  ctx.lineTo(box.x + radius, bottom)
  ctx.quadraticCurveTo(box.x, bottom, box.x, bottom - radius)
  ctx.lineTo(box.x, box.y + radius)
  ctx.quadraticCurveTo(box.x, box.y, box.x + radius, box.y)
  ctx.closePath()
  ctx.stroke()
}

function drawCenteredTopNotices(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  notices: Array<{ text: string; color?: "red" | "black" }>
) {
  const visible = notices.filter((notice) => notice.text.trim())
  if (visible.length === 0) return

  const maxFontSize = 16
  const lineHeight = 20
  const firstBaseline = 88 - ((visible.length - 1) * lineHeight) / 2

  ctx.save()
  ctx.beginPath()
  ctx.rect(520, 22, 300, 116)
  ctx.clip()
  ctx.textAlign = "center"
  visible.forEach((notice, index) => {
    let renderedText = notice.text.trim().toUpperCase()
    let fontSize = maxFontSize
    for (; fontSize > 10; fontSize--) {
      ctx.font = `bold ${fontSize}px DejaVuSansBold`
      if (ctx.measureText(renderedText).width <= 290) break
    }
    ctx.font = `bold ${fontSize}px DejaVuSansBold`
    while (renderedText && ctx.measureText(`${renderedText}…`).width > 290) {
      renderedText = renderedText.slice(0, -1).trimEnd()
    }
    if (renderedText !== notice.text.trim().toUpperCase()) renderedText = `${renderedText}…`
    ctx.fillStyle = notice.color === "black" ? "black" : "rgb(220,0,0)"
    ctx.fillText(renderedText, 670, firstBaseline + index * lineHeight)
  })
  ctx.restore()
}

function wrapText(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []

  for (const word of words) {
    const candidate = lines.length === 0 ? word : `${lines[lines.length - 1]} ${word}`
    if (lines.length === 0 || ctx.measureText(candidate).width <= maxWidth) {
      if (lines.length === 0) lines.push(word)
      else lines[lines.length - 1] = candidate
    } else {
      lines.push(word)
    }
  }

  return lines
}

function fitWrappedText(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  text: string,
  maxWidth: number,
  maxLines: number,
  maxFontSize: number,
  minFontSize: number,
  maxHeight?: number
): { fontSize: number; lines: string[] } {
  for (let fontSize = maxFontSize; fontSize >= minFontSize; fontSize--) {
    ctx.font = `${fontSize}px DejaVuSans`
    const lines = wrapText(ctx, text, maxWidth)
    const lineHeight = fontSize + 1
    if (lines.length <= maxLines && (!maxHeight || lines.length * lineHeight <= maxHeight)) {
      return { fontSize, lines }
    }
  }

  ctx.font = `${minFontSize}px DejaVuSans`
  const lines = wrapText(ctx, text, maxWidth).slice(0, maxLines)
  let lastLine = lines[maxLines - 1] ?? ""
  while (lastLine && ctx.measureText(`${lastLine}…`).width > maxWidth) {
    lastLine = lastLine.slice(0, -1).trimEnd()
  }
  lines[maxLines - 1] = `${lastLine}…`
  return { fontSize: minFontSize, lines }
}

function registerFonts() {
  const fontsDir = path.join(process.cwd(), "public", "fonts")
  GlobalFonts.registerFromPath(path.join(fontsDir, "DejaVuSans.ttf"), "DejaVuSans")
  GlobalFonts.registerFromPath(path.join(fontsDir, "DejaVuSans-Bold.ttf"), "DejaVuSansBold")
}

export async function renderForm(
  templatePath: string,
  fields: ExtractedFields,
  annotations?: HeaderAnnotations
): Promise<Buffer> {
  registerFonts()

  const templateBuffer = fs.readFileSync(templatePath)
  const templateImage = await loadImage(templateBuffer)
  const W = templateImage.width
  const H = templateImage.height

  const canvas = createCanvas(W, H)
  const ctx = canvas.getContext("2d")

  // Draw template
  ctx.drawImage(templateImage, 0, 0)

  if (annotations) {
    ctx.strokeStyle = "rgb(220,0,0)"
    ctx.lineWidth = 2

    if (annotations.primaryStatus !== "none") {
      strokeRoundedBox(ctx, HEADER_BOXES[annotations.primaryStatus])
    }
    if (annotations.carrier !== "none") {
      strokeRoundedBox(ctx, HEADER_BOXES[annotations.carrier])
    }
    for (const flag of annotations.flags) {
      if (flag === "oon_ins_plan_red_box") {
        const payorField = FIELDS.find((field) => field.key === "payor")
        if (payorField) {
          const value = fields.payor || "MISSING"
          const boxWidth = payorField.x2 - payorField.x
          const boxHeight = payorField.boxHeight ?? BOX_HEIGHT
          const fitted = fitWrappedText(
            ctx,
            value,
            boxWidth - 4,
            payorField.maxLines ?? 2,
            payorField.maxFontSize ?? FONT_SIZE,
            payorField.minFontSize ?? 12,
            boxHeight - 2
          )
          const lineHeight = fitted.fontSize + 1
          const totalHeight = fitted.lines.length * lineHeight
          const firstBaseline = payorField.y - (boxHeight - totalHeight) / 2 - totalHeight + fitted.fontSize
          const renderedWidth = Math.max(...fitted.lines.map((line) => ctx.measureText(line).width))
          const left = payorField.x - 8
          const top = firstBaseline - fitted.fontSize - 6
          const bottom = firstBaseline + (fitted.lines.length - 1) * lineHeight + 7
          strokeRoundedBox(ctx, {
            x: left,
            y: top,
            width: Math.min(boxWidth + 16, Math.max(82, renderedWidth + 20)),
            height: bottom - top,
          })
        }
        continue
      }
      if (flag === "px_ex_freq") {
        ctx.font = `${FONT_SIZE}px DejaVuSans`
        const valueWidth = ctx.measureText(fields.freq_exam_prophy || "").width
        const rightEdge = Math.min(480, Math.max(220, 111 + valueWidth + 10))
        strokeRoundedBox(ctx, { x: 20, y: 1444, width: rightEdge - 20, height: 41 })
        continue
      }
      if (flag === "prob_d140_freq") {
        ctx.font = `${FONT_SIZE}px DejaVuSans`
        const valueWidth = ctx.measureText(fields.freq_prob_d140 || "").width
        const rightEdge = Math.min(350, Math.max(245, 141 + valueWidth + 10))
        strokeRoundedBox(ctx, { x: 20, y: 1492, width: rightEdge - 20, height: 43 })
        continue
      }
      if (flag === "bwx_freq") {
        ctx.font = `${FONT_SIZE}px DejaVuSans`
        const valueWidth = ctx.measureText(fields.freq_bwx || "").width
        const rightEdge = Math.min(1200, Math.max(1160, 1071 + valueWidth + 10))
        strokeRoundedBox(ctx, { x: 972, y: 1445, width: rightEdge - 972, height: 41 })
        continue
      }
      strokeRoundedBox(ctx, HEADER_BOXES[flag])
    }
  }

  // --- Render standard fields ---
  for (const field of FIELDS) {
    const value: string = (fields as unknown as Record<string, string>)[field.key] ?? "MISSING"
    const boxW = field.x2 - field.x
    const boxH = field.boxHeight ?? BOX_HEIGHT
    const forceRed = annotations?.redFields?.includes(field.key) ?? false

    if (field.topDown) {
      // REV22 Sealants: transparent top-down multiline, ending above Y=1020.
      const sourceLines = value.split("\n").map((line) => line.trim()).filter(Boolean)
      let fontSize = FONT_SIZE
      const boundaryY = 1020
      const lineSpacing = 16
      const wrapSourceLines = () => sourceLines.flatMap((line) => wrapText(ctx, line, boxW))

      ctx.font = `${fontSize}px DejaVuSans`
      let lines = wrapSourceLines()

      if (field.y + fontSize + Math.max(0, lines.length - 1) * lineSpacing > boundaryY) {
        fontSize = 16
        ctx.font = `${fontSize}px DejaVuSans`
        lines = wrapSourceLines()
      }

      const maxLines = Math.floor((boundaryY - field.y - fontSize) / lineSpacing) + 1
      if (lines.length > maxLines) {
        lines = lines.slice(0, Math.max(1, maxLines))
      }

      ctx.fillStyle = forceRed ? "rgb(220,0,0)" : "black"
      ctx.font = `${fontSize}px DejaVuSans`
      lines.forEach((line, i) => {
        ctx.fillText(line, field.x, field.y + fontSize + i * lineSpacing)
      })
      continue
    }

    const isOrthoOverride = (field.key === "ortho_max" || field.key === "ortho_pct") && annotations?.orthoColor
    const redFeeSchedules = new Set(["DPO-CAP", "LOW-FEE", "AUTH"])
    ctx.fillStyle = forceRed
      ? "rgb(220,0,0)"
      : field.key === "incentive_plan" && annotations?.incentiveColor
        ? annotations.incentiveColor === "red" ? "rgb(220,0,0)" : "black"
        : isOrthoOverride
        ? annotations?.orthoColor === "red" ? "rgb(220,0,0)" : "black"
        : field.key === "fee_schedule" && redFeeSchedules.has(value.trim().toUpperCase())
          ? "rgb(220,0,0)"
          : "black"
    if (field.maxLines && field.maxLines > 1) {
        const horizontalPadding = 2
        const maxFontSize = field.maxFontSize ?? FONT_SIZE
        const fitted = fitWrappedText(
          ctx,
          value,
          boxW - horizontalPadding * 2,
          field.maxLines,
          maxFontSize,
          field.minFontSize ?? 12,
          boxH - 2
        )
        const lineHeight = fitted.fontSize + 1
        const totalHeight = fitted.lines.length * lineHeight
        const firstBaseline = field.y - (boxH - totalHeight) / 2 - totalHeight + fitted.fontSize
        fitted.lines.forEach((line, index) => {
          ctx.fillText(line, field.x + horizontalPadding, firstBaseline + index * lineHeight)
        })
    } else {
      ctx.font = `${FONT_SIZE}px DejaVuSans`
      ctx.fillText(value, field.x, field.y - 2)
    }
  }

  // --- Centered top alerts ---
  const cob = fields.cob?.trim()
  let cobAlertText: string | null = null
  {
    const normalizedCob = cob?.toUpperCase() ?? ""
    const cobIsUnknown = !cob || ["MISSING", "REVIEW", "UNKNOWN", "PLEASE REVIEW"].includes(normalizedCob)
    const cobIsNonDup = /NON[\s-]*(?:DUP|DUPLICATION)/.test(normalizedCob)
    const automaticAlertText = cobIsUnknown
      ? "COB-UNKNOWN"
      : cobIsNonDup
        ? "NON DUPLICATION OF BENEFITS!!!"
        : /CARVE[\s-]*OUT/.test(normalizedCob)
          ? "CARVE OUT COB"
          : normalizedCob === "MOB" || /MAINTENANCE OF BENEFITS/.test(normalizedCob)
            ? "MAINTENANCE OF BENEFITS COB"
            : ["NO COB", "DOES NOT COORDINATE", "NO COORDINATION OF BENEFITS"].includes(normalizedCob)
              ? "NO COORDINATION OF BENEFITS"
              : null
    cobAlertText = annotations?.cobAlertText !== undefined
      ? annotations.cobAlertText.trim() || null
      : automaticAlertText
  }

  drawCenteredTopNotices(ctx, [
    ...(annotations?.topNoticeText?.trim() ? [{ text: annotations.topNoticeText, color: annotations.topNoticeColor }] : []),
    ...(annotations?.bwxFreqAlert ? [{ text: "BWX FREQ", color: "red" as const }] : []),
    ...(annotations?.incentiveAlert ? [{ text: "INCENTIVE", color: "red" as const }] : []),
    ...(annotations?.hygSixMonthAlert ? [{ text: "HYG 6 MONTHS + 1 DAY", color: "red" as const }] : []),
    ...(cobAlertText ? [{ text: cobAlertText, color: "red" as const }] : []),
  ])

  // --- Night Guard circle ---
  ctx.strokeStyle = "black"
  ctx.lineWidth = CIRCLE_THICKNESS
  if (fields.ng_circle === "YES") {
    ctx.strokeStyle = "rgb(0,150,70)"
    ctx.beginPath()
    ctx.arc(CIRCLES.ng_yes.cx, CIRCLES.ng_yes.cy, CIRCLE_RADIUS, 0, Math.PI * 2)
    ctx.stroke()
  } else if (fields.ng_circle === "NO") {
    ctx.beginPath()
    ctx.arc(CIRCLES.ng_no.cx, CIRCLES.ng_no.cy, CIRCLE_RADIUS, 0, Math.PI * 2)
    ctx.stroke()
  }

  // --- Posterior Comp downgrade circle ---
  ctx.strokeStyle = "black"
  const posteriorDowngrade = fields.post_comp_downgrade?.trim().toUpperCase()
  if (posteriorDowngrade === "YES") {
    ctx.strokeStyle = "rgb(220,0,0)"
    ctx.beginPath()
    ctx.arc(CIRCLES.post_comp_amalgam.cx, CIRCLES.post_comp_amalgam.cy, CIRCLE_RADIUS, 0, Math.PI * 2)
    ctx.stroke()
  } else if (posteriorDowngrade === "NO") {
    ctx.beginPath()
    ctx.arc(CIRCLES.post_comp_yes.cx, CIRCLES.post_comp_yes.cy, CIRCLE_RADIUS, 0, Math.PI * 2)
    ctx.stroke()
  }

  // Encode through a lossless canvas buffer and retain full 4:4:4 chroma detail.
  // This prevents saturated red warning text from bleeding into the white background.
  return sharp(canvas.toBuffer("image/png"))
    .withMetadata({ density: 72 })
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .toBuffer()
}

export function outputFilename(fields: ExtractedFields): string {
  const date = new Date().toISOString().split("T")[0]
  const groupNumber = fields.group_number === "MISSING" ? "UNKNOWN GROUP NUMBER" : fields.group_number
  const groupName = fields.group_name === "MISSING" ? "UNKNOWN GROUP NAME" : fields.group_name
  return (
    [fields.patient_name, groupNumber, groupName, date]
      .join(" ")
      .replace(/[/\\:*?"<>|]/g, "-")
      .replace(/\s+/g, " ")
      .trim() + ".jpg"
  )
}
