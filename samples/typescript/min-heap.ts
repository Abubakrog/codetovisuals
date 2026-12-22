class MinHeap {
  heap: number[] = [];

  push(value: number): void {
    this.heap.push(value);
    let i = this.heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.heap[parent] <= this.heap[i]) break;
      [this.heap[parent], this.heap[i]] = [this.heap[i], this.heap[parent]];
      i = parent;
    }
  }
}

const h = new MinHeap();
for (const v of [9, 5, 7, 2, 8, 1]) h.push(v);
console.log("Smallest:", h.heap[0]);
