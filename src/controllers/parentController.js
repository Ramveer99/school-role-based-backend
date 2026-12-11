import { getDefaultPassword } from '../services/defaultPasswordService.js';
import mongoose from 'mongoose';
import { orgFilter, profileHasRole } from '../middleware/auth.js';
import { User, Profile, Parent, StudentParent, Student } from '../models/index.js';
import { createAuthUser, resolveOrgId } from '../utils/users.js';
import { attachAvatarUrls } from '../utils/avatarMap.js';
import { sendParentCredentials } from '../services/emailService.js';
import { parsePagination } from '../utils/pagination.js';

async function syncParentAuthAccount(parentDoc, updates = {}) {
  if (!parentDoc?.profile_id) return;

  const profile = await Profile.findById(parentDoc.profile_id);
  if (!profile) return;

  const user = await User.findById(profile.user_id);
  if (!user) return;

  const nextEmail = typeof updates.email === 'string' ? updates.email.toLowerCase().trim() : null;
  const nextFullName = typeof updates.full_name === 'string' ? updates.full_name.trim() : null;
  const nextPhone = updates.phone !== undefined ? updates.phone || null : undefined;

  if (nextEmail && nextEmail !== user.email) {
    const existingUser = await User.findOne({ email: nextEmail, _id: { $ne: user._id } });
    if (existingUser) {
      const err = new Error('User account with this email already exists');
      err.statusCode = 409;
      throw err;
    }
    user.email = nextEmail;
  }

  if (updates.password) {
    user.password = updates.password;
  }

  if (nextFullName) {
    profile.full_name = nextFullName;
  }

  if (nextPhone !== undefined) {
    profile.phone = nextPhone;
  }

  if (nextEmail) {
    profile.email = nextEmail;
  }

  await user.save();
  await profile.save();
}

export async function getParents(req, res, next) {
  try {
    const pagination = parsePagination(req.query);
    if (!pagination) {
      return res.status(400).json({
        success: false,
        error: 'page must be a positive integer and limit must be an integer between 1 and 100',
      });
    }

    const profile = req.profile;
    let filter = orgFilter(profile);

    // Parent can only view own record
    if (profile.role === 'parent') {
      filter = {
        ...filter,
        $or: [
          { profile_id: new mongoose.Types.ObjectId(profile.id) },
          { email: profile.email?.toLowerCase().trim() },
        ],
      };
    }

    const [rows, total] = await Promise.all([
      Parent.find(filter)
        .sort({ created_at: -1, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Parent.countDocuments(filter),
    ]);
    const parentIds = rows.map((p) => p._id);

    let children = [];
    if (parentIds.length) {
      children = await StudentParent.find({ parent_id: { $in: parentIds } }).populate(
        'student_id',
        'full_name admission_no class_grade section phone email roll_no gender dob address status'
      );
    }

    const data = rows.map((p) => {
      const json = p.toJSON();
      return {
        ...json,
        children: children
          .filter((c) => c.parent_id.toString() === p._id.toString())
          .map((c) => {
            if (!c.student_id) return null;
            const sJson = c.student_id.toJSON();
            return {
              ...sJson,
              id: sJson.id || c.student_id._id.toString(),
              name: c.student_id.full_name,
              class: c.student_id.class_grade
                ? (c.student_id.section ? `${c.student_id.class_grade}-${c.student_id.section}` : c.student_id.class_grade)
                : '',
            };
          })
          .filter(Boolean),
      };
    });

    return res.json({
      data: await attachAvatarUrls(data),
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.ceil(total / pagination.limit),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getMyChildren(req, res, next) {
  try {
    const profile = req.profile;
    if (profile.role !== 'parent' && profile.role !== 'admin' && profile.role !== 'super_admin') {
      return res.status(403).json({ success: false, error: 'Forbidden: Parent access required' });
    }

    let parent;
    if (profile.role === 'parent') {
      parent = await Parent.findOne({
        $or: [
          { profile_id: new mongoose.Types.ObjectId(profile.id) },
          { email: profile.email?.toLowerCase().trim() },
        ],
      });
    } else if (req.query.parent_id) {
      parent = await Parent.findById(req.query.parent_id);
    }

    if (!parent) {
      return res.json([]);
    }

    const links = await StudentParent.find({ parent_id: parent._id }).select('student_id');
    const studentIds = links.map((l) => l.student_id);

    if (!studentIds.length) {
      return res.json([]);
    }

    const students = await Student.find({ _id: { $in: studentIds } })
      .populate('teacher_id', 'full_name email phone')
      .sort({ full_name: 1 });

    const formatted = students.map((s) => {
      const json = s.toJSON();
      return {
        ...json,
        id: s._id.toString(),
        name: s.full_name,
        full_name: s.full_name,
        admission_no: s.admission_no,
        class: s.class_grade ? (s.section ? `${s.class_grade}-${s.section}` : s.class_grade) : '',
        class_grade: s.class_grade || '',
        grade: s.class_grade || '',
        section: s.section || '',
        phone: s.phone || '',
        email: s.email || '',
        roll_no: s.roll_no || '',
        gender: s.gender || '',
        dob: s.dob || null,
        address: s.address || '',
        status: s.status || 'Active',
        teacher_id: s.teacher_id?._id?.toString?.() || json.teacher_id || null,
        teacher_name: s.teacher_id?.full_name || null,
      };
    });

    const enriched = await attachAvatarUrls(formatted);
    return res.json(enriched);
  } catch (err) {
    return next(err);
  }
}

export async function getParentById(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid parent ID' });
    }

    const parent = await Parent.findById(id);
    if (!parent) return res.status(404).json({ success: false, error: 'Parent not found' });

    const profile = req.profile;

    // Check organization isolation
    if (
      profile.role !== 'super_admin' &&
      parent.organization_id.toString() !== profile.organization_id?.toString()
    ) {
      return res.status(403).json({ success: false, error: 'Forbidden: Access denied to other organization' });
    }

    // Parent can only view own record
    if (profile.role === 'parent' && parent.profile_id?.toString() !== profile.id?.toString()) {
      return res.status(403).json({ success: false, error: 'Forbidden: Cannot access other parent records' });
    }

    const childrenLinks = await StudentParent.find({ parent_id: parent._id }).populate(
      'student_id',
      'full_name class_grade section admission_no phone'
    );

    const [enriched] = await attachAvatarUrls([
      {
        ...parent.toJSON(),
        children: childrenLinks.map((c) => (c.student_id ? c.student_id.toJSON() : null)).filter(Boolean),
      },
    ]);
    return res.json(enriched);
  } catch (err) {
    return next(err);
  }
}

export async function createParent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden: Admin access required' });
    }

    const b = req.body || {};
    if (!b.full_name || !b.email) {
      return res.status(400).json({ success: false, error: 'full_name and email required' });
    }

    const organization_id = resolveOrgId(req.profile, b.organization_id);
    if (!organization_id) return res.status(400).json({ success: false, error: 'organization_id required' });

    const normalizedEmail = b.email.toLowerCase().trim();
    const existing = await Parent.findOne({
      organization_id,
      email: normalizedEmail,
    });
    if (existing) return res.json(existing.toJSON());

    const tempPassword = await getDefaultPassword(organization_id);
    const userId = await createAuthUser({
      email: normalizedEmail,
      password: tempPassword,
      full_name: b.full_name,
      role: 'parent',
      organization_id,
      phone: b.phone,
      avatar_image: b.avatar_image,
    });

    const parent = await Parent.create({
      organization_id,
      profile_id: userId,
      full_name: b.full_name,
      email: normalizedEmail,
      phone: b.phone || null,
      occupation: b.occupation || null,
      address: b.address || null,
    });

    await sendParentCredentials({
      email: normalizedEmail,
      fullName: b.full_name,
      studentName: 'Parent Portal',
      temporaryPassword: tempPassword,
      schoolName: 'EduCore School',
    });

    return res.status(201).json({
      success: true,
      ok: true,
      parent: parent.toJSON(),
      message: 'Parent account created. Login credentials have been sent to their email.',
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateParent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const id = req.params.id || req.body?.id;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Valid parent ID required' });
    }

    const filter = { _id: id, ...orgFilter(req.profile) };
    const { id: _ignored, password, ...updateData } = req.body || {};
    if (updateData.email) {
      updateData.email = updateData.email.toLowerCase().trim();
    }
    if (updateData.full_name) {
      updateData.full_name = updateData.full_name.trim();
    }
    if (updateData.phone !== undefined) {
      updateData.phone = updateData.phone || null;
    }

    const parent = await Parent.findOne(filter);
    if (!parent) return res.status(404).json({ success: false, error: 'Parent not found' });

    try {
      await syncParentAuthAccount(parent, { ...updateData, password });
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message || 'Could not update parent login account' });
    }

    const updated = await Parent.findOneAndUpdate(filter, updateData, { new: true });
    if (!updated) return res.status(404).json({ success: false, error: 'Parent not found' });

    return res.json(updated.toJSON());
  } catch (err) {
    return next(err);
  }
}

export async function deleteParent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const id = req.params.id || req.body?.id;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Valid parent ID required' });
    }

    const deleted = await Parent.findOneAndDelete({ _id: id, ...orgFilter(req.profile) });
    if (!deleted) return res.status(404).json({ success: false, error: 'Parent not found' });

    await StudentParent.deleteMany({ parent_id: id });
    return res.json({ ok: true, success: true, message: 'Parent deleted successfully' });
  } catch (err) {
    return next(err);
  }
}

export default {
  getParents,
  getMyChildren,
  getParentById,
  createParent,
  updateParent,
  deleteParent,
};
