function twoSum(nums: number[], target: number): [number, number] | null {
  const seen = new Map<number, number>();
  for (let i = 0; i < nums.length; i++) {
    const need = target - nums[i];
    const at = seen.get(need);
    if (at !== undefined) return [at, i];
    seen.set(nums[i], i);
  }
  return null;
}

const nums: number[] = [11, 4, 7, 15, 2];
console.log(twoSum(nums, 9));
