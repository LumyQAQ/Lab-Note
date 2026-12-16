"""Optional offline macOS ImageIO + Vision adapter. Input arrives only on stdin."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

_slots = threading.BoundedSemaphore(1)

# The fixed program never interpolates client text, names or paths. The service
# passes just the validated bytes. No files are retained, even on decoder failure.
_SWIFT = r'''
import Foundation
import ImageIO
import Vision

let data = FileHandle.standardInput.readDataToEndOfFile()
let preview = CommandLine.arguments.last == "thumbnail"
guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let kind = CGImageSourceGetType(source) as String?,
      let props = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
      let w = props[kCGImagePropertyPixelWidth] as? Int,
      let h = props[kCGImagePropertyPixelHeight] as? Int,
      w > 0, h > 0, w <= 16384, h <= 16384, w*h <= 50000000 else {exit(2)}
let heic = ["public.heic", "public.heif"].contains(kind)
guard heic == (CommandLine.arguments.dropLast().last == "heic") else {exit(3)}
let options: [CFString:Any] = [
  kCGImageSourceCreateThumbnailFromImageAlways: true,
  kCGImageSourceCreateThumbnailWithTransform: true,
  kCGImageSourceThumbnailMaxPixelSize: preview ? 1500 : 4096
]
guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {exit(4)}
var result: [String:Any] = ["width":w,"height":h]
if preview {
  let bytes = NSMutableData()
  guard let target = CGImageDestinationCreateWithData(bytes,"public.jpeg" as CFString,1,nil) else {exit(5)}
  CGImageDestinationAddImage(target,image,[kCGImageDestinationLossyCompressionQuality:0.82] as CFDictionary)
  guard CGImageDestinationFinalize(target), bytes.length <= 1800000 else {exit(6)}
  result["thumbnail"] = bytes.base64EncodedString(options:[])
} else {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  if #available(macOS 13.0,*) {request.recognitionLanguages=["zh-Hans","en-US"]}
  do { try VNImageRequestHandler(cgImage:image,options:[:]).perform([request]) } catch {exit(7)}
  let lines = request.results ?? []
  result["truncated"] = lines.count > 500
  result["lines"] = lines.prefix(500).compactMap { obs -> [String:Any]? in
    guard let candidate = obs.topCandidates(1).first else {return nil}
    return ["text":String(candidate.string.prefix(500)),"x":obs.boundingBox.midX,"y":1-obs.boundingBox.midY]
  }
}
if let resultData = try? JSONSerialization.data(withJSONObject:result) {
  FileHandle.standardOutput.write(resultData)
}
'''


def process(raw, *, heic=False, thumbnail=False):
    if sys.platform != 'darwin' or not Path('/usr/bin/swift').is_file():
        raise ValueError('本机未提供 macOS 图片识别，可改用 JPEG 或手工摘录')
    if heic and (len(raw)<16 or raw[4:8]!=b'ftyp' or raw[8:12] not in (b'heic',b'heix',b'mif1',b'heif')):
        raise ValueError('HEIC 文件头或格式不正确')
    if not _slots.acquire(blocking=False):
        raise ValueError('本机正在处理另一张图片，请稍后重试')
    try:
        if subprocess.run(['/usr/bin/xcode-select','-p'], capture_output=True, timeout=4).returncode:
            raise ValueError('未找到 Mac 命令行工具，请改用 JPEG 或手工摘录')
        with tempfile.TemporaryDirectory(prefix='lab-vision-') as temp:
            program = Path(temp)/'ReadImage.swift'
            program.write_text(_SWIFT,encoding='utf-8')
            proc = subprocess.run(['/usr/bin/swift',str(program),'heic' if heic else 'image',
                                   'thumbnail' if thumbnail else 'ocr'], input=raw, capture_output=True,
                                  cwd=temp, timeout=65)
        if proc.returncode or len(proc.stdout)>2600000:
            raise ValueError('无法在本机读取此图片，请检查格式，或改用 JPEG 及手工摘录')
        result=json.loads(proc.stdout)
        if thumbnail:
            return {**result,'mime':'image/heic'}
        lines=result['lines']
        if not lines:
            raise ValueError('图片中未识别到文字，可手工摘录')
        # Vision may emit text in column order; sort separate boxes into visual rows.
        ordered=[]
        for entry in sorted(lines,key=lambda line:line['y']):
            if not ordered or entry['y']-ordered[-1][0]['y']>0.008:
                ordered.append([])
            ordered[-1].append(entry)
        text='\n'.join('\t'.join(c['text'] for c in sorted(row,key=lambda v:v['x'])) for row in ordered)
        return {'text':text[:30000],'truncated':result['truncated'] or len(text)>30000}
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        raise ValueError('本机识别不可用，仍可手工摘录或选择其他图片') from None
    finally:
        _slots.release()
