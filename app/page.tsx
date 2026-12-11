"use client"

import { useEffect, useState, useRef } from "react"
import { FIELDS } from "@/lib/fields"

type Status = "idle" | "extracting" | "review" | "rendering" | "done" | "error"
type ReviewConflict = {
  field_key: string
  label: string
  question: string
  options: string[]
  source_details: string[]
}

type ReviewResponse = {
  reviewRequired: true
  fields: Record<string, unknown>
  conflicts: ReviewConflict[]
  reviewReasons: string[]
  costUsd: number | null
}

const APP_VERSION = "V1.57"

type CobChoice = "harvested" | "standard" | "non_dup" | "carve_out" | "mob" | "no_cob" | "unknown" | "custom"
type IncentiveChoice = "yes" | "no"
type OrthoMissingChoice = "auth" | "missing" | "custom"
type WaitingPeriodChoice = "harvested" | "custom" | "review"
type MissingFieldChoice = "harvested" | "custom" | "unknown" | "auth"

function predefinedCobAlert(value: unknown) {
  const normalized = String(value ?? "").trim().toUpperCase()
  if (!normalized || ["MISSING", "REVIEW", "UNKNOWN", "PLEASE REVIEW"].includes(normalized)) return "COB-UNKNOWN"
  if (/NON[\s-]*(?:DUP|DUPLICATION)/.test(normalized)) return "NON DUPLICATION OF BENEFITS!!!"
  if (/CARVE[\s-]*OUT/.test(normalized)) return "CARVE OUT COB"
  if (normalized === "MOB" || /MAINTENANCE OF BENEFITS/.test(normalized)) return "MAINTENANCE OF BENEFITS COB"
  if (["NO COB", "DOES NOT COORDINATE", "NO COORDINATION OF BENEFITS"].includes(normalized)) return "NO COORDINATION OF BENEFITS"
  return ""
}

function orthoDataIsMissing(fields: Record<string, unknown> | null) {
  if (!fields) return false
  const missing = (value: unknown) => !String(value ?? "").trim() || String(value).trim().toUpperCase() === "MISSING"
  return missing(fields.ortho_max) || missing(fields.ortho_pct)
}

const DEDICATED_REVIEW_FIELDS = new Set([
  "group_number", "cob", "incentive_plan", "waiting_period", "ortho_max", "ortho_pct",
])

function needsMissingReview(value: unknown) {
  const normalized = String(value ?? "").trim().toUpperCase()
  return !normalized ||
    /^(?:N\/A|UNKNOWN|MISSING|REVIEW|PLEASE\s+REVIEW)(?:\b|\s*[:\-–—])/.test(normalized) ||
    /\b(?:REVIEW\s+REQUIRED|PLEASE\s+REVIEW)\b/.test(normalized)
}

function defaultMissingFieldChoice(value: unknown): MissingFieldChoice {
  const normalized = String(value ?? "").trim().toUpperCase()
  return /\b(?:UNKNOWN|REVIEW)\b/.test(normalized) ? "auth" : "custom"
}

function compsFrequencyNeedsBox(fields: Record<string, unknown> | null) {
  if (!fields) return false
  const value = String(fields.freq_composite ?? "").trim().toUpperCase()
  return /\bUNLIMITED\b|\bNO\s+(?:FREQ(?:UENCY)?|LIMIT(?:ATION)?)\b/.test(value)
}

function missingReviewFields(fields: Record<string, unknown> | null) {
  if (!fields) return []
  return FIELDS.filter((field, index) =>
    FIELDS.findIndex((candidate) => candidate.key === field.key) === index &&
    !DEDICATED_REVIEW_FIELDS.has(field.key) &&
    needsMissingReview(fields[field.key])
  )
}

function fieldLabel(key: string) {
  const labels: Record<string, string> = {
    crown_downgrade: "Crown Downgrade",
    assignment_of_benefits: "Assignment Pay Office",
    prev_apply_max: "PREV Apply Max",
    freq_exam_prophy: "Prof/Ex Frequency",
    freq_prob_d140: "Problem D0140 Frequency",
    freq_bwx: "BWX Frequency",
  }
  return labels[key] ?? key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined
    ? ""
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value)
  return `"${text.replaceAll('"', '""')}"`
}

function buildCsv(record: Record<string, unknown>) {
  const columns = Object.keys(record)
  return `${columns.map(csvCell).join(",")}\r\n${columns.map((column) => csvCell(record[column])).join(",")}\r\n`
}

const HEADER_FLAGS = [
  ["oon_auth", "?OON? - AUTH"],
  ["ok_for_hyg", "OK FOR HYG"],
  ["col_pct", "COL %"],
  ["col_ded", "COL DED"],
  ["col_dpo_cap", "COL DPO-CAP"],
  ["col_hyg", "COL HYG!"],
  ["col_full_ucr", "COL FULL UCR"],
  ["prev_col_pct_ded", "COL % PREV/COL DED PREV"],
  ["fmx_col_pct_ded", "FMX % / FMX DED"],
  ["pas_col_pct_ded", "PAs % / PA DED"],
  ["px_ex_freq", "PX/EX FREQ"],
  ["prob_d140_freq", "PROB D140 FREQ"],
  ["bwx_freq", "BWX FREQ"],
  ["oon_ins_plan_red_box", "OON INS PLAN RED BOX (Up/Right)"],
  ["incentive_plan_red_box", "INCENTIVE PLAN RED BOX"],
  ["fluoride_freq", "FLUORIDE FREQ"],
] as const

export default function Home() {
  const [status, setStatus] = useState<Status>("idle")
  const [errorMsg, setErrorMsg] = useState("")
  const [resultUrl, setResultUrl] = useState("")
  const [resultBlob, setResultBlob] = useState<Blob | null>(null)
  const [previewUrl, setPreviewUrl] = useState("")
  const [filename, setFilename] = useState("")
  const [completedFields, setCompletedFields] = useState<Record<string, unknown> | null>(null)
  const [completedAnnotations, setCompletedAnnotations] = useState<Record<string, unknown> | null>(null)
  const [costUsd, setCostUsd] = useState<number | null>(null)
  const [passcode, setPasscode] = useState("")
  const [fullFile, setFullFile] = useState<File | null>(null)
  const [basicFile, setBasicFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState<"full" | "basic" | null>(null)
  const [pendingFields, setPendingFields] = useState<Record<string, unknown> | null>(null)
  const [conflicts, setConflicts] = useState<ReviewConflict[]>([])
  const [choices, setChoices] = useState<Record<number, string>>({})
  const [customValues, setCustomValues] = useState<Record<number, string>>({})
  const [reviewNotes, setReviewNotes] = useState("")
  const [extractionReviewReasons, setExtractionReviewReasons] = useState<string[]>([])
  const [primaryStatus, setPrimaryStatus] = useState("none")
  const [carrier, setCarrier] = useState("")
  const [headerFlags, setHeaderFlags] = useState<string[]>([])
  const [groupNumberChoice, setGroupNumberChoice] = useState<"harvested" | "append" | "custom">("harvested")
  const [groupNumberAppend, setGroupNumberAppend] = useState("")
  const [groupNumberCustom, setGroupNumberCustom] = useState("")
  const [cobChoice, setCobChoice] = useState<CobChoice>("harvested")
  const [cobCustom, setCobCustom] = useState("")
  const [showSelectedCobAlert, setShowSelectedCobAlert] = useState(false)
  const [incentiveChoice, setIncentiveChoice] = useState<IncentiveChoice>("no")
  const [incentiveAlert, setIncentiveAlert] = useState(false)
  const [incentiveRedBox, setIncentiveRedBox] = useState(false)
  const [orthoMissingChoice, setOrthoMissingChoice] = useState<OrthoMissingChoice>("auth")
  const [orthoCustom, setOrthoCustom] = useState("")
  const [orthoCustomColor, setOrthoCustomColor] = useState<"red" | "black">("red")
  const [hygSixMonthAlert, setHygSixMonthAlert] = useState(false)
  const [waitingPeriodChoice, setWaitingPeriodChoice] = useState<WaitingPeriodChoice>("harvested")
  const [waitingPeriodCustom, setWaitingPeriodCustom] = useState("")
  const [missingFieldChoices, setMissingFieldChoices] = useState<Record<string, MissingFieldChoice>>({})
  const [missingFieldCustom, setMissingFieldCustom] = useState<Record<string, string>>({})
  const [redFields, setRedFields] = useState<string[]>([])
  const [copayAlertEnabled, setCopayAlertEnabled] = useState(false)
  const [copayAlertColor, setCopayAlertColor] = useState<"red" | "black">("red")
  const [copayAlertChoice, setCopayAlertChoice] = useState<"standard" | "custom">("standard")
  const [copayAlertCustom, setCopayAlertCustom] = useState("")
  const [bwxFreqAlert, setBwxFreqAlert] = useState(false)
  const [compsRedBox, setCompsRedBox] = useState<"yes" | "no">("no")
  const fullInputRef = useRef<HTMLInputElement>(null)
  const basicInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (status !== "review" || !pendingFields) return

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      const draftFields = { ...pendingFields }

      for (const field of missingReviewFields(pendingFields)) {
        const choice = missingFieldChoices[field.key] ?? defaultMissingFieldChoice(pendingFields[field.key])
        if (choice === "unknown") draftFields[field.key] = "UNKNOWN"
        if (choice === "auth") draftFields[field.key] = "AUTH"
        if (choice === "custom" && missingFieldCustom[field.key]?.trim()) {
          draftFields[field.key] = missingFieldCustom[field.key].trim()
        }
      }

      conflicts.forEach((conflict, index) => {
        if (["cob", "waiting_period"].includes(conflict.field_key) || needsMissingReview(pendingFields[conflict.field_key])) return
        const choice = choices[index]
        const selected = choice === "__custom__" ? customValues[index]?.trim() : choice
        if (selected) draftFields[conflict.field_key] = selected
      })

      const harvestedGroup = String(pendingFields.group_number ?? "")
      if (groupNumberChoice === "append" && groupNumberAppend.trim()) draftFields.group_number = `${harvestedGroup}${groupNumberAppend.trim()}`
      if (groupNumberChoice === "custom" && groupNumberCustom.trim()) draftFields.group_number = groupNumberCustom.trim()

      const cobValues: Record<Exclude<CobChoice, "harvested" | "custom">, string> = {
        standard: "Standard", non_dup: "NON-DUP", carve_out: "CARVE OUT", mob: "MOB",
        no_cob: "NO COB", unknown: "UNKNOWN",
      }
      const draftCob = cobChoice === "harvested"
        ? String(pendingFields.cob ?? "")
        : cobChoice === "custom"
          ? cobCustom.trim() || String(pendingFields.cob ?? "")
          : cobValues[cobChoice]
      draftFields.cob = draftCob
      draftFields.incentive_plan = incentiveChoice.toUpperCase()

      if (waitingPeriodChoice === "review") draftFields.waiting_period = "REVIEW"
      if (waitingPeriodChoice === "custom" && waitingPeriodCustom.trim()) draftFields.waiting_period = waitingPeriodCustom.trim()

      let orthoColor: "red" | "black" | undefined
      if (orthoDataIsMissing(pendingFields)) {
        const draftOrtho = orthoMissingChoice === "auth" ? "AUTH" : orthoMissingChoice === "missing" ? "MISSING" : orthoCustom.trim()
        if (draftOrtho) {
          draftFields.ortho_max = draftOrtho
          draftFields.ortho_pct = ""
        }
        orthoColor = orthoMissingChoice === "auth"
          ? "black"
          : orthoMissingChoice === "custom"
            ? orthoCustomColor
            : "red"
      }

      const cobAlertText = cobChoice === "harvested" || cobChoice === "custom"
        ? showSelectedCobAlert ? predefinedCobAlert(draftCob) || draftCob : ""
        : predefinedCobAlert(draftCob)

      try {
        const res = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            passcode,
            fields: draftFields,
            annotations: {
              primaryStatus: primaryStatus || "none",
              carrier: carrier || "none",
              flags: [
                ...headerFlags,
                ...(incentiveRedBox ? ["incentive_plan_red_box"] : []),
                ...(compsFrequencyNeedsBox(pendingFields) && compsRedBox === "yes" ? ["comps_freq"] : []),
              ],
              cobAlertText,
              incentiveAlert,
              incentiveColor: incentiveChoice === "yes" ? "red" : "black",
              orthoColor,
              hygSixMonthAlert,
              redFields,
              topNoticeText: copayAlertEnabled
                ? (copayAlertChoice === "custom" ? copayAlertCustom.trim() || "COL COPAY ON HYG DPO-CAP" : "COL COPAY ON HYG DPO-CAP")
                : "",
              topNoticeColor: copayAlertColor,
              bwxFreqAlert: headerFlags.includes("bwx_freq") && bwxFreqAlert,
            },
          }),
        })
        if (!res.ok) return
        const nextUrl = URL.createObjectURL(await res.blob())
        setPreviewUrl((current) => {
          if (current) URL.revokeObjectURL(current)
          return nextUrl
        })
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          // Keep the last usable preview if a draft refresh fails.
        }
      }
    }, 250)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [status, pendingFields, passcode, conflicts, choices, customValues, primaryStatus, carrier, headerFlags,
    groupNumberChoice, groupNumberAppend, groupNumberCustom, cobChoice, cobCustom, showSelectedCobAlert,
    incentiveChoice, incentiveAlert, incentiveRedBox, orthoMissingChoice, orthoCustom, orthoCustomColor,
    hygSixMonthAlert, waitingPeriodChoice, waitingPeriodCustom, missingFieldChoices, missingFieldCustom, redFields,
    copayAlertEnabled, copayAlertColor, copayAlertChoice, copayAlertCustom, bwxFreqAlert, compsRedBox])

  function selectFile(file: File, role: "full" | "basic") {
    if (file.type !== "application/pdf") {
      setErrorMsg("Please upload a PDF file.")
      setStatus("error")
      return
    }

    if (role === "full") setFullFile(file)
    else setBasicFile(file)
    setErrorMsg("")
    setStatus("idle")
  }

  async function handleSubmit() {
    if (!fullFile) {
      setErrorMsg("Please select the required Full Breakdown PDF.")
      setStatus("error")
      return
    }

    setStatus("extracting")
    setErrorMsg("")
    setResultUrl("")
    setResultBlob(null)
    setCompletedFields(null)
    setCompletedAnnotations(null)
    setPreviewUrl("")
    setCostUsd(null)
    setPendingFields(null)
    setConflicts([])
    setChoices({})
    setCustomValues({})
    setReviewNotes("")
    setExtractionReviewReasons([])
    setPrimaryStatus("none")
    setCarrier("")
    setHeaderFlags([])
    setGroupNumberChoice("harvested")
    setGroupNumberAppend("")
    setGroupNumberCustom("")
    setCobChoice("harvested")
    setCobCustom("")
    setShowSelectedCobAlert(false)
    setIncentiveChoice("no")
    setIncentiveAlert(false)
    setIncentiveRedBox(false)
    setOrthoMissingChoice("auth")
    setOrthoCustom("")
    setOrthoCustomColor("red")
    setHygSixMonthAlert(false)
    setWaitingPeriodChoice("harvested")
    setWaitingPeriodCustom("")
    setMissingFieldChoices({})
    setMissingFieldCustom({})
    setRedFields([])
    setCopayAlertEnabled(false)
    setCopayAlertColor("red")
    setCopayAlertChoice("standard")
    setCopayAlertCustom("")
    setBwxFreqAlert(false)
    setCompsRedBox("no")

    const formData = new FormData()
    formData.append("passcode", passcode)
    formData.append("full_pdf", fullFile)
    if (basicFile) formData.append("basic_pdf", basicFile)

    try {
      const res = await fetch("/api/process", { method: "POST", body: formData })

      if (res.status === 409) {
        const json = await res.json() as ReviewResponse
        setPendingFields(json.fields)
        setConflicts(json.conflicts)
        setChoices(Object.fromEntries(
          json.conflicts.flatMap((conflict, index) => {
            if (conflict.options.length === 0) return [[index, "__custom__"]]
            if (conflict.field_key !== "fee_schedule") return []
            const recommendation = json.fields.fee_schedule
            return typeof recommendation === "string" && conflict.options.includes(recommendation)
              ? [[index, recommendation]]
              : []
          })
        ))
        setExtractionReviewReasons(json.reviewReasons)
        setIncentiveChoice(String(json.fields.incentive_plan ?? "").trim().toUpperCase() === "YES" ? "yes" : "no")
        setMissingFieldChoices(Object.fromEntries(
          missingReviewFields(json.fields).map((field) => [field.key, defaultMissingFieldChoice(json.fields[field.key])])
        ))
        setCompsRedBox(compsFrequencyNeedsBox(json.fields) ? "yes" : "no")
        setShowSelectedCobAlert(Boolean(predefinedCobAlert(json.fields.cob)))
        setCostUsd(json.costUsd)
        setStatus("review")
        return
      }

      if (!res.ok) {
        const json = await res.json() as { error?: string; reasons?: string[]; costUsd?: number | null }
        if (typeof json.costUsd === "number") setCostUsd(json.costUsd)
        const reasons = json.reasons?.length ? ` ${json.reasons.join(" ")}` : ""
        if (json.reasons?.length) setReviewNotes(json.reasons.join("\n"))
        throw new Error(`${json.error ?? "Processing failed"}${reasons}`)
      }

      await acceptRenderedImage(res)
      const costHeader = res.headers.get("X-OpenAI-Cost-USD")
      setCostUsd(costHeader ? Number(costHeader) : null)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong"
      setErrorMsg(message)
      setReviewNotes((current) => current || message)
      setStatus("error")
    }
  }

  async function acceptRenderedImage(
    res: Response,
    completed?: { fields: Record<string, unknown>; annotations: Record<string, unknown> }
  ) {
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const disposition = res.headers.get("Content-Disposition") ?? ""
    const match = disposition.match(/filename="(.+)"/)
    setFilename(match ? match[1] : "benefits_form.jpg")
    setResultUrl(url)
    setResultBlob(blob)
    setCompletedFields(completed?.fields ?? null)
    setCompletedAnnotations(completed?.annotations ?? null)
    setStatus("done")
  }

  function downloadJpgCsvFiles() {
    if (!resultBlob || !completedFields || !completedAnnotations) return
    setErrorMsg("")
    try {
      const baseName = filename.replace(/\.jpe?g$/i, "") || "benefits_breakdown"
      const csvRecord: Record<string, unknown> = {
        export_version: APP_VERSION,
        exported_at: new Date().toISOString(),
        completed_jpg_filename: filename,
        source_full_pdf: fullFile?.name ?? "",
        source_basic_pdf: basicFile?.name ?? "",
        estimated_openai_cost_usd: costUsd,
        review_notes: reviewNotes,
        ...completedFields,
        annotation_primary_status: completedAnnotations.primaryStatus,
        annotation_carrier: completedAnnotations.carrier,
        annotation_flags: completedAnnotations.flags,
        annotation_cob_alert_text: completedAnnotations.cobAlertText,
        annotation_incentive_alert: completedAnnotations.incentiveAlert,
        annotation_incentive_color: completedAnnotations.incentiveColor,
        annotation_ortho_color: completedAnnotations.orthoColor,
        annotation_hyg_six_month_alert: completedAnnotations.hygSixMonthAlert,
        annotation_red_fields: completedAnnotations.redFields,
        annotation_top_notice_text: completedAnnotations.topNoticeText,
        annotation_top_notice_color: completedAnnotations.topNoticeColor,
        annotation_bwx_frequency_alert: completedAnnotations.bwxFreqAlert,
      }
      const csvUrl = URL.createObjectURL(new Blob([buildCsv(csvRecord)], { type: "text/csv;charset=utf-8" }))
      const triggerDownload = (url: string, downloadName: string) => {
        const link = document.createElement("a")
        link.href = url
        link.download = downloadName
        document.body.appendChild(link)
        link.click()
        link.remove()
      }
      triggerDownload(resultUrl, filename)
      triggerDownload(csvUrl, `${baseName}.csv`)
      window.setTimeout(() => URL.revokeObjectURL(csvUrl), 1000)
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Could not download the JPG and CSV files.")
    }
  }

  async function handleResolvedRender() {
    if (!pendingFields) return

    if (!primaryStatus) {
      setErrorMsg("Please choose PRIMARY, SECONDARY, or No Box.")
      return
    }
    if (!carrier) {
      setErrorMsg("Please choose a carrier box or No Box.")
      return
    }

    const resolvedFields = { ...pendingFields }
    const notes: string[] = [...extractionReviewReasons]
    const missingFields = missingReviewFields(pendingFields)
    const missingFieldKeys = new Set(missingFields.map((field) => field.key))

    for (const field of missingFields) {
      const choice = missingFieldChoices[field.key] ?? defaultMissingFieldChoice(pendingFields[field.key])
      const harvested = String(pendingFields[field.key] ?? "")
      const resolvedValue = choice === "harvested"
        ? harvested
        : choice === "unknown"
          ? "UNKNOWN"
          : choice === "auth"
            ? "AUTH"
            : (missingFieldCustom[field.key] ?? "").trim()
      if (choice === "custom" && !resolvedValue) {
        setErrorMsg(`Please enter the custom value for ${fieldLabel(field.key)}.`)
        return
      }
      resolvedFields[field.key] = resolvedValue
      notes.push([
        `${fieldLabel(field.key)} Missing-Value Confirmation`,
        `Harvested value: ${harvested || "(blank)"}`,
        `Value printed: ${resolvedValue || "(blank)"}`,
        `Color: ${redFields.includes(field.key) ? "red" : "black"}`,
      ].join("\n"))
    }

    for (const [index, conflict] of conflicts.entries()) {
      if (conflict.field_key === "cob" || conflict.field_key === "waiting_period" || missingFieldKeys.has(conflict.field_key)) continue
      const choice = choices[index]
      const selectedValue = choice === "__custom__" ? customValues[index]?.trim() : choice
      if (!selectedValue) {
        setErrorMsg(`Please choose a value for ${conflict.label}.`)
        return
      }

      if (!(conflict.field_key === "waiting_period" && selectedValue === "OK to continue")) {
        resolvedFields[conflict.field_key] = selectedValue
      }
      notes.push([
        `${conflict.label}: ${conflict.question}`,
        ...conflict.source_details.map((detail) => `- ${detail}`),
        `User selected: ${selectedValue}`,
      ].join("\n"))
    }

    const harvestedGroupNumber = String(pendingFields.group_number ?? "").trim()
    let resolvedGroupNumber = harvestedGroupNumber
    if (groupNumberChoice === "append") {
      const suffix = groupNumberAppend.trim()
      if (!suffix) {
        setErrorMsg("Please enter the text to add to the harvested group number.")
        return
      }
      resolvedGroupNumber = `${harvestedGroupNumber}${suffix}`
    } else if (groupNumberChoice === "custom") {
      resolvedGroupNumber = groupNumberCustom.trim()
      if (!resolvedGroupNumber) {
        setErrorMsg("Please enter the correct group number.")
        return
      }
    }
    resolvedFields.group_number = resolvedGroupNumber
    notes.push([
      "Group Number Confirmation: Correct Group Number?",
      `Harvested number: ${harvestedGroupNumber}`,
      `User selected: ${groupNumberChoice}`,
      `Number printed: ${resolvedGroupNumber}`,
    ].join("\n"))

    const harvestedCob = String(pendingFields.cob ?? "").trim()
    const cobValues: Record<Exclude<CobChoice, "harvested" | "custom">, string> = {
      standard: "Standard",
      non_dup: "NON-DUP",
      carve_out: "CARVE OUT",
      mob: "MOB",
      no_cob: "NO COB",
      unknown: "UNKNOWN",
    }
    const resolvedCob = cobChoice === "harvested"
      ? harvestedCob
      : cobChoice === "custom"
        ? cobCustom.trim()
        : cobValues[cobChoice]
    if (!resolvedCob) {
      setErrorMsg("Please enter the custom Coordination of Benefits value.")
      return
    }
    resolvedFields.cob = resolvedCob
    const cobAlertText = cobChoice === "harvested" || cobChoice === "custom"
      ? showSelectedCobAlert
        ? predefinedCobAlert(resolvedCob) || resolvedCob
        : ""
      : predefinedCobAlert(resolvedCob)
    notes.push([
      "Coordination of Benefits Confirmation",
      `Harvested value: ${harvestedCob}`,
      `Value printed: ${resolvedCob}`,
      `Red top warning: ${cobAlertText || "None"}`,
    ].join("\n"))

    const harvestedIncentive = String(pendingFields.incentive_plan ?? "UNKNOWN").trim()
    const resolvedIncentive = incentiveChoice.toUpperCase()
    resolvedFields.incentive_plan = resolvedIncentive
    notes.push([
      "Incentive Plan Confirmation",
      `Harvested value: ${harvestedIncentive}`,
      `Value printed: ${resolvedIncentive}`,
      `Red INCENTIVE label: ${incentiveAlert ? "Yes" : "No"}`,
      `Red box around Incentive Plan field: ${incentiveRedBox ? "Yes" : "No"}`,
    ].join("\n"))

    const harvestedWaitingPeriod = String(pendingFields.waiting_period ?? "").trim()
    const resolvedWaitingPeriod = waitingPeriodChoice === "harvested"
      ? harvestedWaitingPeriod
      : waitingPeriodChoice === "review"
        ? "REVIEW"
        : waitingPeriodCustom.trim()
    if (waitingPeriodChoice === "custom" && !resolvedWaitingPeriod) {
      setErrorMsg("Please enter the custom waiting-period value.")
      return
    }
    resolvedFields.waiting_period = resolvedWaitingPeriod
    notes.push([
      "Waiting Period Confirmation",
      `Harvested value: ${harvestedWaitingPeriod}`,
      `Source: ${String(pendingFields.waiting_period_source ?? "MISSING")}`,
      `Value printed: ${resolvedWaitingPeriod}`,
    ].join("\n"))

    let orthoColor: "red" | "black" | undefined
    if (orthoDataIsMissing(pendingFields)) {
      const resolvedOrtho = orthoMissingChoice === "auth"
        ? "AUTH"
        : orthoMissingChoice === "missing"
          ? "MISSING"
          : orthoCustom.trim()
      if (orthoMissingChoice === "custom" && !resolvedOrtho) {
        setErrorMsg("Please enter the custom Ortho value.")
        return
      }
      orthoColor = orthoMissingChoice === "auth"
        ? "black"
        : orthoMissingChoice === "custom"
          ? orthoCustomColor
          : "red"
      resolvedFields.ortho_max = resolvedOrtho
      resolvedFields.ortho_pct = ""
      notes.push([
        "Missing Ortho Confirmation",
        `Harvested Ortho MAX: ${String(pendingFields.ortho_max ?? "")}`,
        `Harvested Ortho %: ${String(pendingFields.ortho_pct ?? "")}`,
        `Value printed: ${resolvedOrtho}`,
        `Color: ${orthoColor}`,
      ].join("\n"))
    }

    const topNoticeText = copayAlertEnabled
      ? copayAlertChoice === "custom"
        ? copayAlertCustom.trim()
        : "COL COPAY ON HYG DPO-CAP"
      : ""
    if (copayAlertEnabled && copayAlertChoice === "custom" && !topNoticeText) {
      setErrorMsg("Please enter the custom top notice text.")
      return
    }
    if (topNoticeText) {
      notes.push([
        "Top Copay Notice",
        `Text: ${topNoticeText.toUpperCase()}`,
        `Color: ${copayAlertColor}`,
      ].join("\n"))
    }
    if (headerFlags.includes("bwx_freq") && bwxFreqAlert) {
      notes.push("BWX FREQ top warning: red")
    }
    if (compsFrequencyNeedsBox(pendingFields)) {
      notes.push([
        "Composite Frequency Alert",
        `Harvested value: ${String(pendingFields.freq_composite ?? "")}`,
        `COMPS red box: ${compsRedBox.toUpperCase()}`,
      ].join("\n"))
    }

    setStatus("rendering")
    setErrorMsg("")
    setReviewNotes(notes.join("\n\n"))

    try {
      const resolvedAnnotations = {
        primaryStatus,
        carrier,
        flags: [
          ...headerFlags,
          ...(incentiveRedBox ? ["incentive_plan_red_box"] : []),
          ...(compsFrequencyNeedsBox(pendingFields) && compsRedBox === "yes" ? ["comps_freq"] : []),
        ],
        cobAlertText,
        incentiveAlert,
        incentiveColor: incentiveChoice === "yes" ? "red" : "black",
        orthoColor,
        hygSixMonthAlert,
        redFields,
        topNoticeText,
        topNoticeColor: copayAlertColor,
        bwxFreqAlert: headerFlags.includes("bwx_freq") && bwxFreqAlert,
      }
      const res = await fetch("/api/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          passcode,
          fields: resolvedFields,
          annotations: resolvedAnnotations,
        }),
      })

      if (!res.ok) {
        const json = await res.json() as { error?: string }
        throw new Error(json.error ?? "Rendering failed")
      }

      await acceptRenderedImage(res, { fields: resolvedFields, annotations: resolvedAnnotations })
    } catch (err) {
      const message = err instanceof Error ? err.message : "Something went wrong"
      setErrorMsg(message)
      setReviewNotes((current) => current || message)
      setStatus("error")
    }
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>, role: "full" | "basic") {
    const file = e.target.files?.[0]
    if (file) selectFile(file, role)
  }

  function onDrop(e: React.DragEvent, role: "full" | "basic") {
    e.preventDefault()
    setDragOver(null)
    const file = e.dataTransfer.files?.[0]
    if (file) selectFile(file, role)
  }

  const busy = status === "extracting" || status === "rendering"

  return (
    <main className="relative min-h-screen bg-gray-50 flex flex-col items-center justify-center p-6">
      <div className="absolute right-4 top-4 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-semibold text-gray-500 shadow-sm">
        {APP_VERSION}
      </div>
      <div className="w-full max-w-lg">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Benefits Form Processor</h1>
          <p className="mt-1 text-sm text-gray-500">Upload a Stratus benefits breakdown PDF to generate a completed form.</p>
        </div>

        <div className="space-y-4">
          {(["full", "basic"] as const).map((role) => {
            const selectedFile = role === "full" ? fullFile : basicFile
            const inputRef = role === "full" ? fullInputRef : basicInputRef
            const label = role === "full" ? "Full Breakdown" : "Basic Breakdown (Not Required)"

            return (
              <div key={role}>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-sm font-semibold text-gray-800">{label}</label>
                  {role === "full" && <span className="text-xs text-gray-400">Required</span>}
                </div>
                <div
                  onClick={() => !busy && inputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(role) }}
                  onDragLeave={() => setDragOver(null)}
                  onDrop={(e) => onDrop(e, role)}
                  className={[
                    "border-2 border-dashed rounded-xl p-7 text-center cursor-pointer transition-colors",
                    dragOver === role
                      ? "border-green-500 bg-green-50 ring-2 ring-green-200"
                      : selectedFile
                        ? "border-green-500 bg-white"
                        : "border-gray-300 bg-white hover:border-gray-400",
                    busy ? "opacity-50 cursor-not-allowed" : "",
                  ].join(" ")}
                >
                  <input
                    ref={inputRef}
                    type="file"
                    accept="application/pdf"
                    className="hidden"
                    onChange={(e) => onInputChange(e, role)}
                    disabled={busy}
                  />
                  <svg className="mx-auto h-8 w-8 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                      d="M9 13h6m-3-3v6m5 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  <p className="mt-2 text-sm font-medium text-gray-700">
                    {selectedFile ? selectedFile.name : "Drop PDF here or click to browse"}
                  </p>
                </div>
              </div>
            )
          })}

          <div>
            <label htmlFor="passcode" className="mb-2 block text-sm font-semibold text-gray-800">
              Passcode
            </label>
            <input
              id="passcode"
              type="password"
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
              autoComplete="current-password"
              disabled={busy}
              placeholder="Enter passcode"
              className="w-full rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy || !fullFile || !passcode}
            className="flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <span className="flex items-center gap-3">
                <span className="h-5 w-5 rounded-full border-2 border-white border-t-transparent animate-spin" />
                {status === "rendering" ? "Rendering resolved form…" : "Extracting fields and rendering form…"}
              </span>
            ) : "Process Benefits"}
          </button>
        </div>

        {status === "error" && (
          <div className="mt-4 space-y-3 rounded-lg bg-red-50 border border-red-200 p-4 text-sm text-red-700">
            <p>{errorMsg}</p>
            {costUsd !== null && <p className="font-medium">Estimated OpenAI cost: ${costUsd.toFixed(4)}</p>}
            {reviewNotes && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <label htmlFor="error-review-notes" className="font-semibold">Review Notes / Extraction Issues</label>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(reviewNotes)}
                    className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
                  >
                    Copy
                  </button>
                </div>
                <textarea
                  id="error-review-notes"
                  readOnly
                  value={reviewNotes}
                  rows={6}
                  className="w-full resize-y rounded-md border border-red-200 bg-white p-3 text-xs text-gray-800"
                />
              </div>
            )}
          </div>
        )}

        {status === "review" && (
          <div className="relative left-1/2 mt-6 w-[min(1100px,calc(100vw-3rem))] -translate-x-1/2 space-y-4 rounded-xl border border-amber-300 bg-amber-50 p-5">
            <div>
              <h2 className="font-semibold text-amber-950">Review required before rendering</h2>
              <p className="mt-1 text-sm text-amber-800">Review the preliminary form, then answer the questions below. This does not make another OpenAI request.</p>
            </div>

            {previewUrl && (
              <div className="rounded-lg border border-amber-200 bg-white p-3">
                <div className="mb-1 flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-gray-900">Preliminary JPG Preview</h3>
                  <a
                    href={previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-semibold text-blue-700 hover:text-blue-900 hover:underline"
                  >
                    Open full size
                  </a>
                </div>
                <p className="mb-3 text-xs text-gray-500">This preview shows the harvested values before your answers are applied.</p>
                <img src={previewUrl} alt="Preliminary benefits form" className="w-full rounded border border-gray-200" />
              </div>
            )}


            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Plan Position</legend>
              <p className="mb-3 text-sm text-gray-700">Choose one red box.</p>
              <div className="space-y-2">
                {[["primary", "PRIMARY"], ["secondary", "SECONDARY"], ["none", "No Box"]].map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name="primary-status" checked={primaryStatus === value} onChange={() => setPrimaryStatus(value)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            {compsFrequencyNeedsBox(pendingFields) && (
              <fieldset className="rounded-lg border border-red-200 bg-white p-4">
                <legend className="px-1 text-sm font-semibold text-red-800">Composite Frequency Alert</legend>
                <p className="mb-2 text-sm text-gray-700">Composite frequency is unlimited or has no frequency limit. Add a red box around COMPS?</p>
                <p className="mb-3 text-xs text-gray-500">Harvested: {String(pendingFields?.freq_composite ?? "")}</p>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                    <input type="radio" name="comps-red-box" checked={compsRedBox === "yes"} onChange={() => setCompsRedBox("yes")} />
                    YES — add red box
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name="comps-red-box" checked={compsRedBox === "no"} onChange={() => setCompsRedBox("no")} />
                    NO
                  </label>
                </div>
              </fieldset>
            )}

            {missingReviewFields(pendingFields).map((field) => {
              const choice = missingFieldChoices[field.key] ?? defaultMissingFieldChoice(pendingFields?.[field.key])
              const harvested = String(pendingFields?.[field.key] ?? "")
              return (
                <fieldset key={field.key} className="rounded-lg border border-amber-200 bg-white p-4">
                  <legend className="px-1 text-sm font-semibold text-gray-900">{fieldLabel(field.key)} Confirmation</legend>
                  <p className="mb-2 text-sm text-gray-700">This value was blank or unclear. Choose what to print.</p>
                  <p className="mb-3 text-xs text-gray-500">Harvested: {harvested || "(blank)"}</p>
                  <div className="space-y-3 text-black">
                    <label className="flex items-center gap-2 text-sm font-semibold">
                      <input type="radio" name={`missing-${field.key}`} checked={choice === "harvested"} onChange={() => setMissingFieldChoices((current) => ({ ...current, [field.key]: "harvested" }))} />
                      HARVESTED{harvested ? `: ${harvested}` : " (blank)"}
                    </label>
                    <div>
                      <label className="flex items-center gap-2 text-sm font-semibold">
                        <input type="radio" name={`missing-${field.key}`} checked={choice === "custom"} onChange={() => setMissingFieldChoices((current) => ({ ...current, [field.key]: "custom" }))} />
                        CUSTOM
                      </label>
                      {choice === "custom" && (
                        <input type="text" value={missingFieldCustom[field.key] ?? ""} onChange={(event) => setMissingFieldCustom((current) => ({ ...current, [field.key]: event.target.value }))} placeholder={`Enter ${fieldLabel(field.key)}`} className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900" />
                      )}
                    </div>
                    <label className="flex items-center gap-2 text-sm font-semibold">
                      <input type="radio" name={`missing-${field.key}`} checked={choice === "unknown"} onChange={() => setMissingFieldChoices((current) => ({ ...current, [field.key]: "unknown" }))} />
                      UNKNOWN
                    </label>
                    <label className="flex items-center gap-2 text-sm font-semibold">
                      <input type="radio" name={`missing-${field.key}`} checked={choice === "auth"} onChange={() => setMissingFieldChoices((current) => ({ ...current, [field.key]: "auth" }))} />
                      AUTH
                    </label>
                    <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                      <input type="checkbox" checked={redFields.includes(field.key)} onChange={(event) => setRedFields((current) => event.target.checked ? [...current, field.key] : current.filter((key) => key !== field.key))} />
                      Print this field in red
                    </label>
                  </div>
                </fieldset>
              )
            })}

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Incentive Plan Confirmation</legend>
              <p className="mb-3 text-sm text-gray-700">Is this an Incentive Plan?</p>
              <div className="space-y-3">
                <p className="text-xs text-gray-500">Harvested: <span className="font-semibold">{String(pendingFields?.incentive_plan ?? "UNKNOWN")}</span></p>
                <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                  <input type="radio" name="incentive-choice" checked={incentiveChoice === "yes"} onChange={() => setIncentiveChoice("yes")} />
                  YES
                </label>
                <label className="flex items-center gap-2 text-sm font-semibold text-black">
                  <input type="radio" name="incentive-choice" checked={incentiveChoice === "no"} onChange={() => setIncentiveChoice("no")} />
                  NO
                </label>
                <label className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                  <input type="checkbox" checked={incentiveRedBox} onChange={(event) => setIncentiveRedBox(event.target.checked)} />
                  Add a red box around the Incentive Plan field
                </label>
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Carrier</legend>
              <p className="mb-3 text-sm text-gray-700">Choose one red box.</p>
              <div className="space-y-2">
                {[["delta", "DELTA"], ["dpo_cap", "DPO-CAP"], ["metlife", "METLIFE"], ["guardian", "GUARDIAN"], ["none", "No Box"]].map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name="carrier" checked={carrier === value} onChange={() => setCarrier(value)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Additional Header Boxes</legend>
              <p className="mb-3 text-sm text-gray-700">Select any combination, or leave all unchecked.</p>
              <div className="space-y-2">
                {HEADER_FLAGS.map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2 text-sm text-gray-800">
                    <input
                      type="checkbox"
                      checked={headerFlags.includes(value)}
                      onChange={() => setHeaderFlags((current) => current.includes(value)
                        ? current.filter((item) => item !== value)
                        : [...current, value])}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-red-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-red-800">Top Text Warnings</legend>
              <p className="mb-3 text-sm text-gray-700">Selected warnings are centered and stacked vertically at the top of the form.</p>
              <div className="space-y-3">
                <label className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                  <input type="checkbox" checked={incentiveAlert} onChange={(event) => setIncentiveAlert(event.target.checked)} />
                  Add red “INCENTIVE” text at top
                </label>
                <label className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                  <input type="checkbox" checked={hygSixMonthAlert} onChange={(event) => setHygSixMonthAlert(event.target.checked)} />
                  Add red “HYG 6 MONTHS + 1 DAY” text at top
                </label>
                {headerFlags.includes("bwx_freq") && (
                  <label className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                    <input type="checkbox" checked={bwxFreqAlert} onChange={(event) => setBwxFreqAlert(event.target.checked)} />
                    Add red “BWX FREQ” text at top
                  </label>
                )}
                <div className="rounded-md border border-gray-200 p-3">
                  <label className="flex items-center gap-2 text-sm font-semibold text-gray-800">
                    <input type="checkbox" checked={copayAlertEnabled} onChange={(event) => setCopayAlertEnabled(event.target.checked)} />
                    Add caps text at top: COL COPAY ON HYG DPO-CAP
                  </label>
                  {copayAlertEnabled && (
                    <div className="mt-3 space-y-3 pl-6">
                      <div className="flex flex-wrap gap-4">
                        <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                          <input type="radio" name="copay-alert-color" checked={copayAlertColor === "red"} onChange={() => setCopayAlertColor("red")} />
                          RED
                        </label>
                        <label className="flex items-center gap-2 text-sm font-semibold text-black">
                          <input type="radio" name="copay-alert-color" checked={copayAlertColor === "black"} onChange={() => setCopayAlertColor("black")} />
                          BLACK
                        </label>
                      </div>
                      <label className="flex items-center gap-2 text-sm text-gray-800">
                        <input type="radio" name="copay-alert-text" checked={copayAlertChoice === "standard"} onChange={() => setCopayAlertChoice("standard")} />
                        COL COPAY ON HYG DPO-CAP
                      </label>
                      <div>
                        <label className="flex items-center gap-2 text-sm text-gray-800">
                          <input type="radio" name="copay-alert-text" checked={copayAlertChoice === "custom"} onChange={() => setCopayAlertChoice("custom")} />
                          CUSTOM
                        </label>
                        {copayAlertChoice === "custom" && (
                          <input type="text" value={copayAlertCustom} onChange={(event) => setCopayAlertCustom(event.target.value)} placeholder="Enter custom top text" className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm uppercase text-gray-900" />
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </fieldset>

            {conflicts.map((conflict, index) => conflict.field_key === "cob" || conflict.field_key === "waiting_period" || missingReviewFields(pendingFields).some((field) => field.key === conflict.field_key) ? null : (
              <fieldset key={`${conflict.field_key}-${index}`} className="rounded-lg border border-amber-200 bg-white p-4">
                <legend className="px-1 text-sm font-semibold text-gray-900">{conflict.label}</legend>
                <p className="mb-3 text-sm text-gray-700">{conflict.question}</p>
                {conflict.source_details.length > 0 && (
                  <ul className="mb-3 list-disc space-y-1 pl-5 text-xs text-gray-500">
                    {conflict.source_details.map((detail, detailIndex) => <li key={detailIndex}>{detail}</li>)}
                  </ul>
                )}
                <div className="space-y-2">
                  {conflict.options.map((option) => (
                    <label key={option} className="flex items-center gap-2 text-sm text-gray-800">
                      <input
                        type="radio"
                        name={`conflict-${index}`}
                        value={option}
                        checked={choices[index] === option}
                        onChange={() => setChoices((current) => ({ ...current, [index]: option }))}
                      />
                      {option}
                      {conflict.field_key === "fee_schedule" &&
                        option.trim().toUpperCase() === String(pendingFields?.fee_schedule ?? "").trim().toUpperCase() && (
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-700">Recommended</span>
                      )}
                    </label>
                  ))}
                  {conflict.field_key !== "waiting_period" && (
                    <label className="flex items-center gap-2 text-sm text-gray-800">
                      <input
                        type="radio"
                        name={`conflict-${index}`}
                        value="__custom__"
                        checked={choices[index] === "__custom__"}
                        onChange={() => setChoices((current) => ({ ...current, [index]: "__custom__" }))}
                      />
                      CUSTOM
                    </label>
                  )}
                  {conflict.field_key !== "waiting_period" && choices[index] === "__custom__" && (
                    <input
                      type="text"
                      value={customValues[index] ?? ""}
                      onChange={(event) => setCustomValues((current) => ({ ...current, [index]: event.target.value }))}
                      placeholder="Enter the value to print"
                      className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900"
                    />
                  )}
                </div>
              </fieldset>
            ))}

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Waiting Period Confirmation</legend>
              <p className="mb-2 text-sm text-gray-700">Confirm what to print in the Waiting Period field.</p>
              <p className="mb-3 text-xs text-gray-500">Source: {String(pendingFields?.waiting_period_source ?? "MISSING")}</p>
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-gray-800">
                  <input type="radio" name="waiting-period-choice" checked={waitingPeriodChoice === "harvested"} onChange={() => setWaitingPeriodChoice("harvested")} />
                  Harvested: <span className="font-semibold">{String(pendingFields?.waiting_period ?? "")}</span>
                </label>
                <div>
                  <label className="flex items-center gap-2 text-sm text-gray-800">
                    <input type="radio" name="waiting-period-choice" checked={waitingPeriodChoice === "custom"} onChange={() => setWaitingPeriodChoice("custom")} />
                    CUSTOM
                  </label>
                  {waitingPeriodChoice === "custom" && (
                    <input type="text" value={waitingPeriodCustom} onChange={(event) => setWaitingPeriodCustom(event.target.value)} placeholder="Enter the waiting-period value" className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900" />
                  )}
                </div>
                <label className="flex items-center gap-2 text-sm text-gray-800">
                  <input type="radio" name="waiting-period-choice" checked={waitingPeriodChoice === "review"} onChange={() => setWaitingPeriodChoice("review")} />
                  REVIEW
                </label>
              </div>
            </fieldset>

            {orthoDataIsMissing(pendingFields) && (
              <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
                <legend className="px-1 text-sm font-semibold text-gray-900">Missing Ortho Information</legend>
                <p className="mb-3 text-sm text-gray-700">Choose what to print in the Ortho MAX field.</p>
                <div className="space-y-3">
                  <label className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                    <input type="radio" name="ortho-missing-choice" checked={orthoMissingChoice === "auth"} onChange={() => setOrthoMissingChoice("auth")} />
                    AUTH — black (default)
                  </label>
                  <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                    <input type="radio" name="ortho-missing-choice" checked={orthoMissingChoice === "missing"} onChange={() => setOrthoMissingChoice("missing")} />
                    MISSING — red
                  </label>
                  <div>
                    <label className="flex items-center gap-2 text-sm text-gray-800">
                      <input type="radio" name="ortho-missing-choice" checked={orthoMissingChoice === "custom"} onChange={() => setOrthoMissingChoice("custom")} />
                      CUSTOM
                    </label>
                    {orthoMissingChoice === "custom" && (
                      <div className="mt-2 space-y-2 pl-6">
                        <input type="text" value={orthoCustom} onChange={(event) => setOrthoCustom(event.target.value)} placeholder="Enter the Ortho value" className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900" />
                        <div className="flex gap-4">
                          <label className="flex items-center gap-2 text-sm font-semibold text-red-700">
                            <input type="radio" name="ortho-custom-color" checked={orthoCustomColor === "red"} onChange={() => setOrthoCustomColor("red")} /> Red
                          </label>
                          <label className="flex items-center gap-2 text-sm text-gray-800">
                            <input type="radio" name="ortho-custom-color" checked={orthoCustomColor === "black"} onChange={() => setOrthoCustomColor("black")} /> Black
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </fieldset>
            )}

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Group Number Confirmation</legend>
              <p className="mb-3 text-sm text-gray-700">Correct Group Number?</p>
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-gray-800">
                  <input
                    type="radio"
                    name="group-number-choice"
                    checked={groupNumberChoice === "harvested"}
                    onChange={() => setGroupNumberChoice("harvested")}
                  />
                  Harvested number: <span className="font-semibold">{String(pendingFields?.group_number ?? "")}</span>
                </label>
                <div>
                  <label className="flex items-center gap-2 text-sm text-gray-800">
                    <input
                      type="radio"
                      name="group-number-choice"
                      checked={groupNumberChoice === "append"}
                      onChange={() => setGroupNumberChoice("append")}
                    />
                    Harvested Number + custom
                  </label>
                  {groupNumberChoice === "append" && (
                    <div className="mt-2 flex items-center gap-2 pl-6">
                      <span className="shrink-0 text-sm font-semibold text-gray-700">{String(pendingFields?.group_number ?? "")} +</span>
                      <input
                        type="text"
                        value={groupNumberAppend}
                        onChange={(event) => setGroupNumberAppend(event.target.value)}
                        placeholder="Type missing portion"
                        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900"
                      />
                    </div>
                  )}
                </div>
                <div>
                  <label className="flex items-center gap-2 text-sm text-gray-800">
                    <input
                      type="radio"
                      name="group-number-choice"
                      checked={groupNumberChoice === "custom"}
                      onChange={() => setGroupNumberChoice("custom")}
                    />
                    Custom
                  </label>
                  {groupNumberChoice === "custom" && (
                    <input
                      type="text"
                      value={groupNumberCustom}
                      onChange={(event) => setGroupNumberCustom(event.target.value)}
                      placeholder="Enter the complete correct group number"
                      className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900"
                    />
                  )}
                </div>
              </div>
            </fieldset>

            <fieldset className="rounded-lg border border-amber-200 bg-white p-4">
              <legend className="px-1 text-sm font-semibold text-gray-900">Coordination of Benefits Confirmation</legend>
              <p className="mb-3 text-sm text-gray-700">Confirm the Coordination of Benefits value to print.</p>
              <div className="space-y-3">
                {([
                  ["harvested", `Harvested value: ${String(pendingFields?.cob ?? "")}`],
                  ["standard", "Standard"],
                  ["non_dup", "NON-DUP"],
                  ["carve_out", "CARVE OUT"],
                  ["mob", "Maintenance of Benefits (MOB)"],
                  ["no_cob", "No COB / Does Not Coordinate"],
                  ["unknown", "UNKNOWN"],
                  ["custom", "CUSTOM"],
                ] as const).map(([value, label]) => (
                  <div key={value}>
                    <label className="flex items-center gap-2 text-sm text-gray-800">
                      <input
                        type="radio"
                        name="cob-choice"
                        checked={cobChoice === value}
                        onChange={() => setCobChoice(value)}
                      />
                      {label}
                    </label>
                    {value === "custom" && cobChoice === "custom" && (
                      <input
                        type="text"
                        value={cobCustom}
                        onChange={(event) => setCobCustom(event.target.value)}
                        placeholder="Enter the Coordination of Benefits value"
                        className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900"
                      />
                    )}
                    {(value === "harvested" || value === "custom") && cobChoice === value && (
                      <label className="mt-2 flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                        <input
                          type="checkbox"
                          checked={showSelectedCobAlert}
                          onChange={(event) => setShowSelectedCobAlert(event.target.checked)}
                        />
                        Add this value as red text at the top
                      </label>
                    )}
                  </div>
                ))}
              </div>
            </fieldset>

            {errorMsg && <p className="text-sm font-medium text-red-700">{errorMsg}</p>}
            <button
              type="button"
              onClick={handleResolvedRender}
              className="flex w-full items-center justify-center rounded-lg bg-amber-600 px-4 py-3 text-sm font-medium text-white hover:bg-amber-700"
            >
              Apply choices and render
            </button>
          </div>
        )}

        {status === "done" && resultUrl && (
          <div className="mt-6 space-y-3">
            <img src={resultUrl} alt="Completed benefits form" className="w-full rounded-lg border border-gray-200 shadow-sm" />
            {errorMsg && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{errorMsg}</p>}
            {costUsd !== null && (
              <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-center text-sm text-gray-700">
                Estimated OpenAI cost for this run: <span className="font-semibold">${costUsd.toFixed(4)}</span>
              </div>
            )}
            {reviewNotes && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <label htmlFor="review-notes" className="text-sm font-semibold text-amber-950">Review Notes / Extraction Issues</label>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(reviewNotes)}
                    className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  >
                    Copy
                  </button>
                </div>
                <textarea
                  id="review-notes"
                  readOnly
                  value={reviewNotes}
                  rows={8}
                  className="w-full resize-y rounded-md border border-amber-200 bg-white p-3 text-xs text-gray-800"
                />
              </div>
            )}
            {resultBlob && completedFields && completedAnnotations && (
              <button
                type="button"
                onClick={downloadJpgCsvFiles}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-green-600 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Download JPG + CSV
              </button>
            )}
            <a
              href={resultUrl}
              download={filename}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue-300 bg-white px-4 py-3 text-sm font-medium text-blue-700 transition-colors hover:bg-blue-50"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              Download JPG only
            </a>
            <button
              onClick={() => {
                setStatus("idle")
                setResultUrl("")
                setResultBlob(null)
                setPreviewUrl("")
                setCompletedFields(null)
                setCompletedAnnotations(null)
                setCostUsd(null)
                setFullFile(null)
                setBasicFile(null)
                setPendingFields(null)
                setConflicts([])
                setChoices({})
                setCustomValues({})
                setReviewNotes("")
                setExtractionReviewReasons([])
                setPrimaryStatus("none")
                setCarrier("")
                setHeaderFlags([])
                setGroupNumberChoice("harvested")
                setGroupNumberAppend("")
                setGroupNumberCustom("")
                setCobChoice("harvested")
                setCobCustom("")
                setShowSelectedCobAlert(false)
                setIncentiveChoice("no")
                setIncentiveAlert(false)
                setIncentiveRedBox(false)
                setOrthoMissingChoice("auth")
                setOrthoCustom("")
                setOrthoCustomColor("red")
                setHygSixMonthAlert(false)
                setWaitingPeriodChoice("harvested")
                setWaitingPeriodCustom("")
                setMissingFieldChoices({})
                setMissingFieldCustom({})
                setRedFields([])
                setCopayAlertEnabled(false)
                setCopayAlertColor("red")
                setCopayAlertChoice("standard")
                setCopayAlertCustom("")
                setBwxFreqAlert(false)
                setCompsRedBox("no")
                if (fullInputRef.current) fullInputRef.current.value = ""
                if (basicInputRef.current) basicInputRef.current.value = ""
              }}
              className="w-full rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-sm py-2 px-4 transition-colors"
            >
              Process another
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
