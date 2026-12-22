class TreeNode<T> {
  value: T;
  left: TreeNode<T> | null = null;
  right: TreeNode<T> | null = null;
  constructor(value: T) {
    this.value = value;
  }
}

function insert(node: TreeNode<number> | null, value: number): TreeNode<number> {
  if (!node) return new TreeNode(value);
  if (value < node.value) node.left = insert(node.left, value);
  else node.right = insert(node.right, value);
  return node;
}

function height<T>(node: TreeNode<T> | null): number {
  if (!node) return 0;
  return 1 + Math.max(height(node.left), height(node.right));
}

let root: TreeNode<number> | null = null;
for (const v of [8, 3, 10, 1, 6]) root = insert(root, v);
console.log("Height:", height(root));
