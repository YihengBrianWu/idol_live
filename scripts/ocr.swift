import Foundation
import Vision

private struct Fragment {
    let text: String
    let bounds: CGRect
}

private func recognize(_ url: URL) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    let languages = try request.supportedRecognitionLanguages()
    request.recognitionLanguages = ["zh-Hans", "en-US", "zh-Hant", "ja-JP"].filter { languages.contains($0) }
    request.usesLanguageCorrection = false

    try VNImageRequestHandler(url: url).perform([request])
    let fragments = (request.results ?? []).compactMap { result -> Fragment? in
        guard let candidate = result.topCandidates(1).first else { return nil }
        return Fragment(text: candidate.string, bounds: result.boundingBox)
    }.sorted { $0.bounds.midY > $1.bounds.midY }

    var rows: [[Fragment]] = []
    for fragment in fragments {
        if let first = rows.last?.first,
           abs(first.bounds.midY - fragment.bounds.midY) < min(first.bounds.height, fragment.bounds.height) * 0.55 {
            rows[rows.count - 1].append(fragment)
        } else {
            rows.append([fragment])
        }
    }
    return rows.map { row in
        row.sorted { $0.bounds.minX < $1.bounds.minX }.map(\.text).joined(separator: "  ")
    }.joined(separator: "\n")
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("用法: ocr <海报路径>\n".utf8))
    exit(1)
}
do {
    print(try recognize(URL(fileURLWithPath: CommandLine.arguments[1])))
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
