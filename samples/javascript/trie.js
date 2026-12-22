class TrieNode {
  constructor() {
    this.children = {};
    this.end = false;
  }
}

const root = new TrieNode();

function insert(word) {
  let node = root;
  for (const ch of word) {
    if (!node.children[ch]) {
      node.children[ch] = new TrieNode();
    }
    node = node.children[ch];
  }
  node.end = true;
}

for (const w of ["car", "cat", "do"]) insert(w);
console.log("Stored 3 words");
