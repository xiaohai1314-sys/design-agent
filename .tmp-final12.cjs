// task body progresses past collect. Error is later in the loop: extractFile? statSync? 
// The ONLY names in the loop: statSync, extractFile, chunkText... and `enqueueByFolder` appears ONLY in buildIndex outside.
// Unless... readIndex or extractFile internally triggers ANOTHER require cycle where documentTool is
// loaded a second time partially (circular deps!): modelAdapter → ... → documentTool? Check circular:
// When documentTool requires '../modelAdapter', modelAdapter may require something that requires documentTool
// again → second copy with hoisting order different → in that second copy, buildIndex executes before
// enqueueByFolder's declaration? No, function decls hoist.
// BUT consts DON'T: if the second evaluation reorders... still function decl hoists.
// Hmm — what about the FIRST evaluation being the "second copy": if a circular import causes
// documentTool to be evaluated as a dependency of modelAdapter BEFORE its own body completes,
// and during that, something calls buildIndex... The error surfaces at call time though.
// Test circularity:
const visited = []
const Module = require('module')
const orig = Module.prototype.require
Module.prototype.require = function(p) {
  visited.push(p)
  return orig.apply(this, arguments)
}
