import Foundation
import NaturalLanguage
guard let model = NLEmbedding.sentenceEmbedding(for: .english) else { fatalError("English sentence model unavailable") }
let input = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
var result = [[Float]]()
for text in input {
  guard let vec = model.vector(for:text) else { fatalError("input not embedded") }
  let norm = sqrt(vec.map{$0*$0}.reduce(0,+))
  guard norm>0 else { fatalError("empty embedding") }
  result.append(vec.map{Float($0/norm)})
}
let output = try JSONEncoder().encode(result)
FileHandle.standardOutput.write(output)
